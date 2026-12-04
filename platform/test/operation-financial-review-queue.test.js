"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"ursinho-financial-queue-"));
process.env.AUTOMATION_DB_FILE=path.join(temp,"automation.json");
process.env.AUTOMATION_LEDGER_FILE=path.join(temp,"ledger.json");
process.env.AUTOMATION_BACKUP_INTERVAL_MIN="99999";
const db=require("../src/automation/database/automationDb");
const settlement=require("../src/automation/services/operationSettlementService");
const operationService=require("../src/automation/services/operationService");
const ledger=settlement.obterLedger();
function depositarReservarCapturar(tenantId,customerId,operationId,reference){
 ledger.depositar({tenantId,customerId,valorCentavos:5000,referenciaPagamento:reference});
 ledger.reservar({tenantId,customerId,operationId,valorCentavos:2000});
 ledger.capturar({tenantId,operationId});
}
test.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
test("não fecha revisão quando o registo fonte desapareceu, mesmo com reserva capturada",()=>{
 const tenantId="TENANT-ORPHAN-CLOSED",customerId="CUSTOMER-ORPHAN-CLOSED",financialOperationId="FINANCIAL-OP-ORPHAN-CLOSED";
 depositarReservarCapturar(tenantId,customerId,financialOperationId,"MPESA-ORPHAN-CLOSED-001");
 const key=tenantId+"|"+financialOperationId;
 db.system.financialReviewQueue[key]={tenantId,financialOperationId,operationId:"DELETED-OPERATION",codigo:"REVISAO_ANTIGA",detalhe:"Revisão criada antes da remoção do registo.",estado:"PENDENTE_REVISAO",criadaEmMs:Date.now()-60000};
 db.save();
 operationService.reconciliarLiquidacoesFinanceiras();
 const item=db.system.financialReviewQueue[key];
 assert.equal(item.estado,"PENDENTE_REVISAO");
 assert.equal(item.codigo,"REGISTO_FINANCEIRO_AUSENTE");
 assert.match(item.detalhe,/investigação humana/i);
 assert.equal(ledger.obterReserva({tenantId,operationId:financialOperationId}).estado,"CAPTURADA");
});
test("fecha revisão quando a operação persistida e a captura são coerentes",()=>{
 const tenantId="TENANT-VALID-REVIEW",customerId="CUSTOMER-VALID-REVIEW",financialOperationId="FINANCIAL-OP-VALID",operationId="OPERATION-VALID";
 depositarReservarCapturar(tenantId,customerId,financialOperationId,"MPESA-VALID-REVIEW-001");
 db.operations[operationId]={id:operationId,tenantId,financialOperationId,financialRequired:true,financialCustomerId:customerId,financialAmountCentavos:2000,estado:"CONCLUIDA"};
 const key=tenantId+"|"+financialOperationId;
 db.system.financialReviewQueue[key]={tenantId,financialOperationId,operationId,codigo:"REVISAO_ANTIGA",detalhe:"Revisão criada antes da reconciliação.",estado:"PENDENTE_REVISAO",criadaEmMs:Date.now()-60000};
 db.save();
 operationService.reconciliarLiquidacoesFinanceiras();
 assert.equal(db.system.financialReviewQueue[key].estado,"RESOLVIDO");
 assert.equal(ledger.obterReserva({tenantId,operationId:financialOperationId}).estado,"CAPTURADA");
});


test("não fecha revisão quando existe operação comum sem metadados financeiros nem reserva", () => {
    const tenantId = "TENANT-NONFINANCIAL";
    const operationId = "ORDINARY-OPERATION";
    db.operations[operationId] = {
        id: operationId,
        tenantId,
        estado: "CONCLUIDA",
        financialRequired: false
    };
    const key = tenantId + "|" + operationId;
    db.system.financialReviewQueue[key] = {
        tenantId,
        financialOperationId: operationId,
        operationId,
        codigo: "REVISAO_ANTIGA",
        detalhe: "Revisão sem metadados financeiros.",
        estado: "PENDENTE_REVISAO",
        criadaEmMs: Date.now() - 60000
    };
    db.save();

    operationService.reconciliarLiquidacoesFinanceiras();

    assert.equal(db.system.financialReviewQueue[key].estado, "PENDENTE_REVISAO");
    assert.equal(db.system.financialReviewQueue[key].codigo, "METADADOS_FINANCEIROS_AUSENTES");
});
