"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"ursinho-financial-review-"));
process.env.AUTOMATION_DB_FILE=path.join(temp,"automation.json");
process.env.AUTOMATION_LEDGER_FILE=path.join(temp,"ledger.json");
const db=require("../src/automation/database/automationDb");
const operationService=require("../src/automation/services/operationService");
const review=require("../src/automation/services/financialReviewService");
let reconciliationCalls=0;
operationService.reconciliarLiquidacoesFinanceiras=()=>{reconciliationCalls++;return{ok:true};};
const key="TENANT-REVIEW|FIN-OP-1";
db.system.financialReviewQueue={
 [key]:{tenantId:"TENANT-REVIEW",financialOperationId:"FIN-OP-1",estado:"PENDENTE_REVISAO",codigo:"RESULTADO_INCERTO",criadaEmMs:1}
};
test.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
test("reconciliação financeira exige motivo e conserva a reserva quando continua pendente",()=>{
 const missing=review.reconciliar({tenantId:"TENANT-REVIEW",financialOperationId:"FIN-OP-1"});
 assert.equal(missing.code,"FINANCIAL_REVIEW_REASON_REQUIRED");
 assert.equal(reconciliationCalls,0);
 const short=review.reconciliar({tenantId:"TENANT-REVIEW",financialOperationId:"FIN-OP-1",motivo:"curto"});
 assert.equal(short.code,"FINANCIAL_REVIEW_REASON_REQUIRED");
 assert.equal(reconciliationCalls,0);
 const result=review.reconciliar({
  tenantId:"TENANT-REVIEW",financialOperationId:"FIN-OP-1",
  por:"admin",motivo:"Verifiquei evidência, operação e estado da reserva."
 });
 assert.equal(result.code,"FINANCIAL_REVIEW_STILL_PENDING");
 assert.equal(reconciliationCalls,1);
 assert.equal(db.system.financialReviewQueue[key].estado,"PENDENTE_REVISAO");
 assert.equal(db.system.financialReviewQueue[key].ultimaAnalise.motivo,"Verifiquei evidência, operação e estado da reserva.");
});
test("reconciliação rejeita uma operação financeira inexistente",()=>{
 const result=review.reconciliar({
  tenantId:"TENANT-REVIEW",financialOperationId:"NO-SUCH-OP",
  motivo:"Análise concluída com evidência."
 });
 assert.equal(result.code,"FINANCIAL_REVIEW_NOT_FOUND");
});
