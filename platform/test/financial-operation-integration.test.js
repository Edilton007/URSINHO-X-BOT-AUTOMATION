"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"ursinho-financial-integration-"));
process.env.AUTOMATION_DB_FILE=path.join(tmp,"automation.json");
process.env.AUTOMATION_LEDGER_FILE=path.join(tmp,"ledger.json");
process.env.AUTOMATION_ALLOW_EXECUTION="true";
process.env.AUTOMATION_ALLOWED_DESTINATIONS="841234567";
process.env.AUTOMATION_BACKUP_INTERVAL_MIN="99999";
const db=require("../src/automation/database/automationDb");
const tenantService=require("../src/automation/services/tenantService");
const telemetry=require("../src/automation/services/simTelemetryService");
const operationService=require("../src/automation/services/operationService");
const settlement=require("../src/automation/services/operationSettlementService");
const {createLedger}=require("../src/automation/services/ledgerService");
const TENANT="TENANT-FIN-1",DEVICE="DEVICE-FIN-1",LICENCE="LIC-FIN-1";
function preparar(){
 db.tenants[TENANT]={id:TENANT,ativo:true,deviceId:DEVICE,licencaId:LICENCE};
 db.licenseCodes[LICENCE]={id:LICENCE,estado:"ATIVA",expiraEmMs:Date.now()+86400000};
 db.devices[DEVICE]={id:DEVICE,tenantId:TENANT,autorizado:true,online:true};
 tenantService.getDeviceDoTenant=()=>({...db.devices[DEVICE]});
 telemetry.escolherSimElegivel=()=>({simId:DEVICE+"-SLOT0",slot:0,subscriptionId:101});
 telemetry.registrarLeituraQuotaTransferivel=()=>({ok:true});
 telemetry.registrarTransferenciaConcluida=()=>({ok:true});
 db.save();
}
let n=0;
function carteira(amount=10000){
 const customerId="CUS-FIN-"+(++n);
 db.customers[customerId]={id:customerId,jid:"cliente-"+n+"@s.whatsapp.net"};
 db.customerTenantRelations[customerId+"::"+TENANT]={customerId,tenantId:TENANT,groupIds:[],estado:"RELACAO_COMERCIAL"};
 db.save();
 const ledger=settlement.obterLedger();
 ledger.depositar({tenantId:TENANT,customerId,valorCentavos:amount,referenciaPagamento:"REF-FIN-"+n});
 return{customerId,ledger};
}
function criar(customerId,externalOrderId,valorCentavos=3000){
 return operationService.criarTransferencia(TENANT,DEVICE,100,"841234567",{
  externalOrderId,financiamento:{tipo:"CARTEIRA_INTERNA",customerId,valorCentavos}
 });
}
function resultado(op,{antes=1000,depois=900,sucesso=true}={}){
 op.estado="EXECUTANDO";op.claimToken="CLAIM-"+op.id;op.claimDeviceId=DEVICE;op.leaseExpiresAtMs=Date.now()+60000;
 const task=db.pendingTasks[op.taskId];assert.ok(task);
 return operationService.registrarResultado(op.taskId,{
  deviceId:DEVICE,claimToken:op.claimToken,simId:task.simId,simSlot:task.simSlot,
  subscriptionId:task.subscriptionId,saldoAntesMB:antes,saldoDepoisMB:depois,
  sucessoRedeReportado:sucesso,logBruto:"resultado simulado no teste automatizado"
 });
}
test("reserva a carteira antes da fila e captura após resultado comprovado",()=>{
 preparar();const{customerId,ledger}=carteira();const op=criar(customerId,"FIN-OK");
 assert.ok(op.id);assert.equal(op.estado,"AGUARDANDO_EXECUCAO");assert.equal(op.financialRequired,true);
 assert.equal(ledger.saldo(TENANT,customerId).disponivelCentavos,7000);
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,3000);
 assert.equal(db.pendingTasks[op.taskId].financialOperationId,op.id);
 assert.equal(resultado(op).estado,"CONCLUIDA");
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,0);
 assert.equal(ledger.movimentos(TENANT,customerId).filter(x=>x.tipo==="CAPTURA").length,1);
});
test("saldo insuficiente e cliente sem relação tenant não criam tarefa",()=>{
 preparar();const{customerId}=carteira(200);
 assert.equal(criar(customerId,"FIN-LOW").code,"SALDO_INSUFICIENTE");
 assert.equal(Object.values(db.operations).some(x=>x.externalOrderId==="FIN-LOW"),false);
 assert.equal(criar("CUS-FOREIGN","FIN-FOREIGN").code,"CLIENTE_FORA_DO_TENANT");
});
test("resultado incerto mantém reserva e abre revisão",()=>{
 preparar();const{customerId,ledger}=carteira();const op=criar(customerId,"FIN-UNCERTAIN");
 assert.equal(resultado(op,{antes:1000,depois:900,sucesso:null}).estado,"PENDENTE_REVISAO");
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,3000);
 assert.ok(Object.values(db.system.financialReviewQueue||{}).some(x=>x.financialOperationId===op.id));
});
test("falha de rede comprovada liberta reserva exactamente uma vez",()=>{
 preparar();const{customerId,ledger}=carteira();const op=criar(customerId,"FIN-FAIL");
 assert.equal(resultado(op,{antes:1000,depois:1000,sucesso:false}).estado,"FALHOU");
 assert.equal(ledger.saldo(TENANT,customerId).disponivelCentavos,10000);
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,0);
 assert.equal(ledger.movimentos(TENANT,customerId).filter(x=>x.tipo==="LIBERTACAO").length,1);
});
test("duas chamadas concorrentes idempotentes não duplicam operação nem reserva",async()=>{
 preparar();const{customerId,ledger}=carteira();
 const[a,b]=await Promise.all([Promise.resolve().then(()=>criar(customerId,"FIN-IDEM")),Promise.resolve().then(()=>criar(customerId,"FIN-IDEM"))]);
 assert.equal(a.id,b.id);assert.equal([a,b].filter(x=>x.idempotente===true).length,1);
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,3000);
 assert.equal(ledger.movimentos(TENANT,customerId).filter(x=>x.tipo==="RESERVA").length,1);
});
test("pedido dividido captura apenas quando todas as suboperações presentes estão CONCLUIDA",()=>{
 const ledger=createLedger(),customerId="CUS-PARENT";
 ledger.depositar({tenantId:TENANT,customerId,valorCentavos:9000,referenciaPagamento:"REF-PARENT"});
 ledger.reservar({tenantId:TENANT,customerId,operationId:"PED-PARENT",valorCentavos:8000});
 const operations={
  "OP-P1":{id:"OP-P1",tenantId:TENANT,pedidoId:"PED-PARENT",financialOperationId:"PED-PARENT",estado:"CONCLUIDA"},
  "OP-P2":{id:"OP-P2",tenantId:TENANT,pedidoId:"PED-PARENT",financialOperationId:"PED-PARENT",estado:"CONCLUIDA"}
 };
 const pedidos={"PED-PARENT":{id:"PED-PARENT",tenantId:TENANT,subOps:["OP-P1","OP-P2"],financialRequired:true,financialCustomerId:customerId,financialAmountCentavos:8000}};
 assert.equal(settlement.liquidarOperacoes(operations,{ledger,pedidos}).capturadas,1);
 assert.equal(ledger.movimentos(TENANT,customerId).filter(x=>x.tipo==="CAPTURA").length,1);
});
test("resultado parcial, suboperação ausente ou cancelada mantém reserva",()=>{
 for(const mode of ["parcial","ausente","cancelada"]){
  const ledger=createLedger(),customerId="CUS-"+mode,pedidoId="PED-"+mode;
  ledger.depositar({tenantId:TENANT,customerId,valorCentavos:9000,referenciaPagamento:"REF-"+mode});
  ledger.reservar({tenantId:TENANT,customerId,operationId:pedidoId,valorCentavos:8000});
  const operations={"OP-P1":{id:"OP-P1",tenantId:TENANT,pedidoId,financialOperationId:pedidoId,estado:mode==="cancelada"?"FALHOU":"CONCLUIDA"}};
  if(mode==="parcial")operations["OP-P2"]={id:"OP-P2",tenantId:TENANT,pedidoId,financialOperationId:pedidoId,estado:"FALHOU"};
  if(mode==="cancelada")operations["OP-P2"]={id:"OP-P2",tenantId:TENANT,pedidoId,financialOperationId:pedidoId,estado:"PENDENTE_REVISAO",motivoPendenteRevisao:"SUBOP_CANCELADA_SEM_EXECUCAO"};
  const pedidos={[pedidoId]:{id:pedidoId,tenantId:TENANT,subOps:["OP-P1","OP-P2"],financialRequired:true,financialCustomerId:customerId,financialAmountCentavos:8000}};
  const r=settlement.liquidarOperacoes(operations,{ledger,pedidos});
  assert.equal(r.capturadas,0);assert.equal(r.libertadas,0);assert.equal(r.inconsistencias.length,1);
  assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,8000);
 }
});
test("cancelamento de parte não executada passa para revisão e não liberta a carteira",()=>{
 preparar();const{customerId,ledger}=carteira(10000),pedidoId="PED-CANCEL";
 ledger.reservar({tenantId:TENANT,customerId,operationId:pedidoId,valorCentavos:8000});
 db.pedidos[pedidoId]={id:pedidoId,tenantId:TENANT,deviceId:DEVICE,subOps:["OP-FAIL","OP-NOT-RUN"],financialRequired:true,financialOperationId:pedidoId,financialCustomerId:customerId,financialAmountCentavos:8000};
 db.operations["OP-FAIL"]={id:"OP-FAIL",tenantId:TENANT,deviceId:DEVICE,pedidoId,seq:1,estado:"FALHOU",megas:100};
 db.operations["OP-NOT-RUN"]={id:"OP-NOT-RUN",tenantId:TENANT,deviceId:DEVICE,pedidoId,seq:2,estado:"PENDENTE",taskId:null,megas:100};
 db.save();operationService.reprocessarPendentes(TENANT);
 assert.equal(db.operations["OP-NOT-RUN"].estado,"PENDENTE_REVISAO");
 operationService.reconciliarLiquidacoesFinanceiras();
 assert.equal(ledger.saldo(TENANT,customerId).reservadoCentavos,8000);
});
test("reserva exigida mas ausente vira inconsistência, não SEM_RESERVA liquidada",()=>{
 const r=settlement.liquidarOperacoes({"OP-MISSING":{id:"OP-MISSING",tenantId:TENANT,estado:"CONCLUIDA",financialRequired:true,financialOperationId:"OP-MISSING"}},{ledger:createLedger()});
 assert.equal(r.capturadas,0);assert.equal(r.inconsistencias[0].codigo,"RESERVA_FINANCEIRA_AUSENTE");
});
