"use strict";

const path = require("node:path");
const { createLedger } = require("./ledgerService");
const { assinaturaOperacoes } = require("./financialSignature");
let instancia = null;

function caminhoDoLedger() {
  if (process.env.AUTOMATION_LEDGER_FILE) return path.resolve(process.env.AUTOMATION_LEDGER_FILE);
  const base = process.env.AUTOMATION_DB_FILE ? path.dirname(path.resolve(process.env.AUTOMATION_DB_FILE)) : path.join(__dirname, "..", "database");
  return path.join(base, "ledger.json");
}
function obterLedger() {
  if (!instancia) instancia = createLedger({ file: caminhoDoLedger() });
  return instancia;
}
function inconsistencia(op, financialOperationId, codigo, detalhe) {
  return { resultado:"INCONSISTENCIA_FINANCEIRA", inconsistencia:{
    tenantId:op.tenantId,operationId:op.id||null,financialOperationId,estado:op.estado||null,codigo,detalhe
  }};
}

function resolverGrupoFinanceiroBase(ledger, op, operations, pedidos) {
  const finId=op.financialOperationId||op.pedidoId||op.id;
  const pedido=op.pedidoId?pedidos?.[op.pedidoId]:null;
  const reserva=ledger.obterReserva({tenantId:op.tenantId,operationId:finId});
  const obrigatoria=op.financialRequired===true||pedido?.financialRequired===true;
  if(!obrigatoria&&!reserva)return{resultado:"SEM_RESERVA_NAO_FINANCIADA"};
  if(!reserva)return inconsistencia(op,finId,"RESERVA_FINANCEIRA_AUSENTE","A operação exige reserva financeira, mas não existe reserva correspondente no ledger.");

  const customerEsperado=pedido?.financialCustomerId||op.financialCustomerId;
  const valorEsperado=pedido?.financialAmountCentavos??op.financialAmountCentavos;
  if((customerEsperado&&reserva.customerId!==customerEsperado)||(Number.isSafeInteger(valorEsperado)&&reserva.valorCentavos!==valorEsperado))
    return inconsistencia(op,finId,"RESERVA_FINANCEIRA_DIVERGENTE","O customerId ou valor da reserva diverge dos metadados persistidos.");

  let grupo=[op];
  if(op.pedidoId){
    if(!pedido||pedido.id!==op.pedidoId||pedido.tenantId!==op.tenantId||!Array.isArray(pedido.subOps)||!pedido.subOps.length)
      return inconsistencia(op,finId,"PEDIDO_FINANCEIRO_AUSENTE","O pedido principal financiado não existe ou não contém suboperações válidas.");
    const ids=pedido.subOps;
    if(new Set(ids).size!==ids.length||ids.some(id=>typeof id!=="string"||!id.trim()))
      return inconsistencia(op,finId,"LISTA_SUBOPERACOES_INVALIDA","A lista de suboperações contém IDs inválidos ou duplicados.");
    grupo=[];
    for(const id of ids){
      const sub=operations?.[id];
      if(!sub)return inconsistencia(op,finId,"SUBOPERACAO_AUSENTE",`A suboperação ${id} não existe. A reserva continua activa para revisão humana.`);
      if(sub.tenantId!==op.tenantId||sub.pedidoId!==pedido.id||(sub.financialOperationId&&sub.financialOperationId!==finId))
        return inconsistencia(op,finId,"SUBOPERACAO_DIVERGENTE",`A suboperação ${id} não pertence ao mesmo Tenant/pedido.`);
      grupo.push(sub);
    }
  }
  const estados=grupo.map(item=>item.estado);
  const todasConcluidas=estados.every(e=>e==="CONCLUIDA");
  const todasFalharam=estados.every(e=>e==="FALHOU");
  if(!todasConcluidas&&!todasFalharam){
    if(reserva.estado!=="ATIVA")return inconsistencia(op,finId,"RESERVA_FECHADA_COM_OPERACAO_ABERTA",`A reserva está ${reserva.estado}, mas o resultado global não é final e uniforme.`);
    if(estados.includes("FALHOU")&&estados.includes("CONCLUIDA"))return inconsistencia(op,finId,"RESULTADO_PARCIAL","Há suboperações CONCLUIDA e FALHOU. A reserva integral permanece activa para revisão humana.");
    if(estados.includes("PENDENTE_REVISAO")||grupo.some(x=>x.motivoFalha||x.motivoPendenteRevisao))
      return inconsistencia(op,finId,"RESULTADO_INCERTO_OU_CANCELADO","Uma suboperação está em revisão ou foi cancelada sem prova de falha de rede. A reserva permanece activa.");
    if(estados.some(e=>!["PENDENTE","AGUARDANDO_EXECUCAO","EXECUTANDO"].includes(e)))
      return inconsistencia(op,finId,"ESTADO_SUBOPERACAO_INVALIDO","Existe um estado de suboperação não reconhecido; a reserva permanece activa.");
    return{resultado:"AGUARDANDO"};
  }
  const acao=todasConcluidas?"capturar":"libertar";
  const esperado=acao==="capturar"?"CAPTURADA":"LIBERTADA";
  if(reserva.estado===esperado)return{resultado:"JA_LIQUIDADA",financialOperationId:finId};
  if(reserva.estado!=="ATIVA")return inconsistencia(op,finId,"RESERVA_FECHADA_EM_SENTIDO_OPPOSTO",`A operação requer ${esperado}, mas a reserva está ${reserva.estado}.`);
  try{
    const mov=ledger[acao]({tenantId:op.tenantId,operationId:finId});
    return{resultado:mov.repetido?"JA_LIQUIDADA":(acao==="capturar"?"CAPTURADA":"LIBERTADA"),financialOperationId:finId,entry:mov.entry};
  }catch(cause){
    if(cause?.code==="RESERVA_INEXISTENTE")return inconsistencia(op,finId,"RESERVA_FINANCEIRA_AUSENTE","A reserva desapareceu durante a liquidação.");
    if(cause?.code==="RESERVA_JA_FECHADA")return inconsistencia(op,finId,"RESERVA_FECHADA_EM_SENTIDO_OPPOSTO","A reserva foi fechada em sentido incompatível com o resultado.");
    return{resultado:"ERRO",erro:{tenantId:op.tenantId,operationId:op.id,financialOperationId:finId,detalhe:cause?.message||String(cause)}};
  }
}

function filaFinanceira(fila) {
  if (fila) return fila;
  try { return require("../database/automationDb").system?.financialReviewQueue || null; }
  catch { return null; }
}

/**
 * Uma inconsistência que um administrador já resolveu (RESOLVIDA) não volta a
 * abrir enquanto as operações do grupo estiverem exactamente no estado que ele
 * viu. Se alguma operação mudar (por exemplo evidência tardia), a inconsistência
 * volta a ser reportada.
 */
function resolverGrupoFinanceiro(ledger, op, operations, pedidos, fila = null) {
  const r = resolverGrupoFinanceiroBase(ledger, op, operations, pedidos);
  if (r.resultado !== "INCONSISTENCIA_FINANCEIRA") return r;

  const finId = op.financialOperationId || op.pedidoId || op.id;
  const entrada = filaFinanceira(fila)?.[`${op.tenantId}|${finId}`];
  if (entrada?.estado === "RESOLVIDA" && entrada.resolucao?.assinatura &&
      entrada.resolucao.assinatura === assinaturaOperacoes(op.tenantId, finId, operations)) {
    return { resultado: "JA_LIQUIDADA", financialOperationId: finId };
  }
  return r;
}
function liquidarOperacao(ledger,op,{operations=null,pedidos={},fila=null}={}){
  return resolverGrupoFinanceiro(ledger,op,operations||(op?.id?{[op.id]:op}:{}),pedidos,fila);
}
function liquidarOperacoes(operations,{ledger=obterLedger(),pedidos={},jaLiquidadas=new Set(),fila=null}={}){
  const resumo={capturadas:0,libertadas:0,inconsistencias:[],erros:[]},processadas=new Set();
  for(const op of Object.values(operations||{})){
    if(!op?.id||!op.tenantId)continue;
    const finId=op.financialOperationId||op.pedidoId||op.id,key=`${op.tenantId}|${finId}`;
    if(processadas.has(key)||jaLiquidadas.has(key))continue;
    processadas.add(key);
    const r=resolverGrupoFinanceiro(ledger,op,operations,pedidos,fila);
    if(r.resultado==="CAPTURADA")resumo.capturadas++;
    else if(r.resultado==="LIBERTADA")resumo.libertadas++;
    else if(r.resultado==="INCONSISTENCIA_FINANCEIRA")resumo.inconsistencias.push(r.inconsistencia);
    else if(r.resultado==="ERRO")resumo.erros.push(r.erro);
    if(["CAPTURADA","LIBERTADA","JA_LIQUIDADA"].includes(r.resultado))jaLiquidadas.add(key);
  }
  return resumo;
}
module.exports={liquidarOperacao,liquidarOperacoes,obterLedger};
