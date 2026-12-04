"use strict";
const db=require("../database/automationDb");
const operationService=require("./operationService");
const {obterLedger}=require("./operationSettlementService");
function listar({incluirResolvidas=false}={}){
 operationService.reconciliarLiquidacoesFinanceiras();const fila=db.system.financialReviewQueue||{};
 return Object.values(fila).filter(x=>incluirResolvidas||x.estado==="PENDENTE_REVISAO").map(item=>{
  const reserva=item.tenantId&&item.financialOperationId?obterLedger().obterReserva({tenantId:item.tenantId,operationId:item.financialOperationId}):null;
  return{...item,reserva:reserva?{...reserva}:null};
 }).sort((a,b)=>(b.atualizadaEmMs||b.criadaEmMs||0)-(a.atualizadaEmMs||a.criadaEmMs||0));
}
function reconciliar({tenantId,financialOperationId,por="admin",motivo=""}){
 const t=String(tenantId||"").trim(),finId=String(financialOperationId||"").trim(),key=t+"|"+finId;
 const razao=String(motivo||"").trim().slice(0,500);
 if(razao.length<8)return{error:"Registe o resultado da análise (mínimo 8 caracteres) antes de reconciliar.",code:"FINANCIAL_REVIEW_REASON_REQUIRED",status:400};
 const fila=db.system.financialReviewQueue||{},anterior=fila[key];if(!anterior)return{error:"Revisão financeira não encontrada.",code:"FINANCIAL_REVIEW_NOT_FOUND",status:404};
 operationService.reconciliarLiquidacoesFinanceiras();const atual=fila[key];
 if(atual?.estado==="PENDENTE_REVISAO"){
  atual.ultimaAnalise={por:String(por||"admin").slice(0,80),motivo:razao,emMs:Date.now()};
  db.auditar?.({tenantId:t,acao:"FINANCIAL_REVIEW_RECHECKED",financialOperationId:finId,codigo:atual.codigo,por:atual.ultimaAnalise.por,motivo:atual.ultimaAnalise.motivo});db.save();
  return{error:"A inconsistência continua presente. A reserva foi mantida e a revisão permanece aberta.",code:"FINANCIAL_REVIEW_STILL_PENDING",status:409,revisao:atual};
 }
 return{ok:true,reconciliada:true,revisao:atual||anterior};
}
module.exports={listar,reconciliar};
