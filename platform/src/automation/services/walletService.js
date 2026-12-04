"use strict";
const db=require("../database/automationDb");
const {obterLedger}=require("./operationSettlementService");
const METODOS=new Set(["MPESA","EMOLA","MKESH","BANCO","MANUAL"]);
function texto(value,name,max=160){const v=String(value||"").trim();if(!v||v.length>max)throw Object.assign(new Error(name+" inválido."),{code:"INPUT_INVALID"});return v;}
function validarClienteTenant(tenantId,customerId){
 const tenant=db.tenants?.[tenantId],customer=db.customers?.[customerId],relation=db.customerTenantRelations?.[customerId+"::"+tenantId];
 if(!tenant||tenant.ativo===false)return{error:"Tenant inexistente ou desactivado.",code:"TENANT_NOT_FOUND"};
 if(!customer||customer.id!==customerId||!relation||relation.customerId!==customerId||relation.tenantId!==tenantId)return{error:"O cliente não tem uma relação interna válida com este Tenant.",code:"CUSTOMER_NOT_LINKED"};
 return{tenant,customer,relation};
}
function depositarCarteira({tenantId,customerId,valorCentavos,referenciaPagamento,metodoPagamento,pagamentoVerificado,por,motivo}){
 let t,c,referencia,autor,razao;try{t=texto(tenantId,"tenantId",120);c=texto(customerId,"customerId",160);referencia=texto(referenciaPagamento,"referenciaPagamento",120);autor=texto(por,"por",80);razao=texto(motivo,"motivo",500);}catch(e){return{error:e.message,code:e.code};}
 const metodo=String(metodoPagamento||"").trim().toUpperCase();
 if(!METODOS.has(metodo))return{error:"Método de pagamento não suportado.",code:"PAYMENT_METHOD_INVALID"};
 if(pagamentoVerificado!==true)return{error:"O pagamento tem de estar confirmado no canal financeiro antes do crédito.",code:"PAYMENT_NOT_VERIFIED"};
 if(razao.length<8)return{error:"Registe como o pagamento foi verificado (mínimo 8 caracteres).",code:"VERIFICATION_REASON_REQUIRED"};
 if(!Number.isSafeInteger(valorCentavos)||valorCentavos<=0)return{error:"O valor tem de ser um inteiro positivo em centavos.",code:"AMOUNT_INVALID"};
 const owner=validarClienteTenant(t,c);if(owner.error)return owner;
 try{const movement=obterLedger().depositar({tenantId:t,customerId:c,valorCentavos,referenciaPagamento:referencia});
  db.auditar?.({tenantId:t,customerId:c,acao:movement.repetido?"WALLET_DEPOSIT_REPLAY":"WALLET_DEPOSIT_CONFIRMED",referenciaPagamento:referencia,metodoPagamento:metodo,valorCentavos,por:autor,motivo:razao,ledgerEntryId:movement.entry.id});db.save();
  return{ok:true,repetido:movement.repetido,customerId:c,saldo:movement.saldo,movimento:movement.entry};
 }catch(e){return{error:e?.message||"Não foi possível lançar o crédito.",code:e?.code||"WALLET_DEPOSIT_FAILED"};}
}
function consultarCarteira(tenantId,customerId){const owner=validarClienteTenant(tenantId,customerId);if(owner.error)return owner;const ledger=obterLedger();return{ok:true,customerId,nome:String(owner.customer.nome||"").slice(0,100),saldo:ledger.saldo(tenantId,customerId),movimentos:ledger.movimentos(tenantId,customerId).slice(-100).reverse()};}
function listarClientesDoTenant(tenantId){
 const tenant=db.tenants?.[tenantId];if(!tenant||tenant.ativo===false)return{error:"Tenant inexistente ou desactivado.",code:"TENANT_NOT_FOUND"};const ledger=obterLedger();
 const clientes=Object.values(db.customerTenantRelations||{}).filter(r=>r.tenantId===tenantId&&r.customerId&&db.customers?.[r.customerId]?.id===r.customerId).map(r=>({customerId:r.customerId,nome:String(db.customers[r.customerId].nome||"").slice(0,100),estado:r.estado||"RELACAO_COMERCIAL",saldo:ledger.saldo(tenantId,r.customerId)})).sort((a,b)=>a.customerId.localeCompare(b.customerId));
 return{ok:true,tenantId,total:clientes.length,clientes};
}
module.exports={depositarCarteira,consultarCarteira,listarClientesDoTenant,validarClienteTenant};
