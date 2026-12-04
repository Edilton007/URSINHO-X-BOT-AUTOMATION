"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),crypto=require("node:crypto");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"ursinho-wallet-checkout-"));
process.env.AUTOMATION_DB_FILE=path.join(tmp,"automation.json");process.env.AUTOMATION_LEDGER_FILE=path.join(tmp,"ledger.json");process.env.AUTOMATION_ALLOW_EXECUTION="false";process.env.AUTOMATION_ALLOWED_DESTINATIONS="841234567";process.env.AUTOMATION_BACKUP_INTERVAL_MIN="99999";
const db=require("../src/automation/database/automationDb"),tenants=require("../src/automation/services/tenantService"),identity=require("../src/automation/services/customerIdentityService"),wallet=require("../src/automation/services/walletService"),settlement=require("../src/automation/services/operationSettlementService"),storefront=require("../src/automation/services/storefrontService"),fulfillment=require("../src/automation/services/orderFulfillmentService"),reviews=require("../src/automation/services/financialReviewService");
let seq=0;
function fixture(device=false){seq++;const tenant=tenants.criarTenant({nome:"Wallet Tenant "+seq}),license=tenants.gerarCodigoLicenca(30);assert.equal(tenants.ativarLicenca(tenant.id,license.codigo).ok,true);if(device)tenants.registrarDevice(tenant.id,"wallet-device-"+seq);const groupId="123456789-1234567890"+String(seq).padStart(2,"0")+"@g.us",pair=identity.criarCodigoAssociacaoGrupo(tenant.id);assert.equal(identity.associarGrupoPorCodigo(groupId,"Wallet Group "+seq,pair.codigo).ok,true);const jid="2588412345"+String(seq).padStart(2,"0")+"@s.whatsapp.net";assert.equal(identity.atualizarMembroGrupo(groupId,jid,"Customer "+seq,true).ok,true);const rel=Object.values(db.customerTenantRelations).find(x=>x.tenantId===tenant.id&&x.groupIds.includes(groupId));assert.ok(rel?.customerId);return{tenant,groupId,jid,customerId:rel.customerId};}
function createOrder(f,code,key){return storefront.criarPedidoPublico(f.slug,{nome:"Cliente checkout",telefone:"861234567",paymentMethodId:"wallet-method",codigoLigacaoCliente:code,customerId:"CUS-INJECTED-BY-BROWSER",items:[{productId:f.productId,quantity:1}]},key);}
test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
test("top-up exige validação, é idempotente e fica isolado por Tenant",()=>{const f=fixture(),other=fixture(),data={tenantId:f.tenant.id,customerId:f.customerId,valorCentavos:5000,referenciaPagamento:"MPESA-REAL-1",metodoPagamento:"MPESA",por:"admin",motivo:"Entrada conferida no histórico M-Pesa."};assert.equal(wallet.depositarCarteira({...data,pagamentoVerificado:false}).code,"PAYMENT_NOT_VERIFIED");const a=wallet.depositarCarteira({...data,pagamentoVerificado:true});assert.equal(a.ok,true);assert.equal(a.saldo.disponivelCentavos,5000);const replay=wallet.depositarCarteira({...data,pagamentoVerificado:true});assert.equal(replay.repetido,true);assert.equal(replay.saldo.disponivelCentavos,5000);assert.equal(wallet.depositarCarteira({...data,valorCentavos:7000,pagamentoVerificado:true,motivo:"Tentativa de valor diferente."}).code,"IDEMPOTENCY_CONFLICT");assert.equal(wallet.consultarCarteira(other.tenant.id,f.customerId).code,"CUSTOMER_NOT_LINKED");});
test("token WhatsApp é temporário, vinculado ao Tenant e de utilização única",()=>{const f=fixture(),issued=identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid);assert.equal(issued.ok,true);assert.match(issued.codigo,/^[A-F0-9]{12}$/);assert.equal(identity.resolverCodigoLigacaoCheckout(f.tenant.id,issued.codigo).customerId,f.customerId);const other=fixture();assert.equal(identity.resolverCodigoLigacaoCheckout(other.tenant.id,issued.codigo).code,"CHECKOUT_CODE_INVALID");assert.equal(identity.consumirCodigoLigacaoCheckout(f.tenant.id,issued.codigo,"ORDER-1").ok,true);assert.equal(identity.consumirCodigoLigacaoCheckout(f.tenant.id,issued.codigo,"ORDER-1").idempotente,true);assert.equal(identity.consumirCodigoLigacaoCheckout(f.tenant.id,issued.codigo,"ORDER-2").code,"CHECKOUT_CODE_USED");const expiring=identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid),hash=crypto.createHash("sha256").update(expiring.codigo).digest("hex");db.system.storefrontCheckoutTokens[hash].expiraEmMs=Date.now()-1;db.save();assert.equal(identity.resolverCodigoLigacaoCheckout(f.tenant.id,expiring.codigo).code,"CHECKOUT_CODE_EXPIRED");});
test("checkout usa customerId interno e reserva fundos antes da autorização",()=>{const f=fixture(true);assert.equal(wallet.depositarCarteira({tenantId:f.tenant.id,customerId:f.customerId,valorCentavos:5000,referenciaPagamento:"EMOLA-ORDER-1",metodoPagamento:"EMOLA",pagamentoVerificado:true,por:"admin",motivo:"Entrada conferida no extrato e-Mola."}).ok,true);const store=storefront.configurarLoja(f.tenant.id,{slug:"wallet-store-"+seq,nome:"Wallet Store",publicado:true,metodosPagamento:[{id:"wallet-method",tipo:"CARTEIRA_INTERNA",nome:"Carteira URSINHO X",ativo:true}]});assert.equal(store.error,undefined);const product=storefront.criarProduto(f.tenant.id,{nome:"Pacote 500 MB",precoMT:25,quantidadeMB:500,categoria:"MENSAL",ativo:true});assert.equal(product.error,undefined);f.slug=store.loja.slug;f.productId=product.produto.id;assert.equal(createOrder(f,"","wallet-no-link-1").code,"CUSTOMER_LINK_REQUIRED");const issued=identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid),created=createOrder(f,issued.codigo,"wallet-order-1");assert.equal(created.ok,true);assert.equal(created.pedido.customerId,f.customerId);assert.equal(created.pedido.checkoutIdentityVerified,true);assert.equal(created.pedido.pagamentoEstado,"RESERVA_CARTEIRA_PENDENTE");assert.notEqual(created.pedido.customerId,"CUS-INJECTED-BY-BROWSER");assert.equal(createOrder(f,issued.codigo,"wallet-order-1").idempotente,true);assert.equal(createOrder(f,issued.codigo,"wallet-order-2").code,"CHECKOUT_CODE_USED");const order=db.storeOrders[created.pedido.id];order.destino="841234567";db.save();const result=fulfillment.cumprirPedidoPago(order.id,f.tenant.id);assert.equal(result.error,undefined,JSON.stringify(result));assert.equal(order.pagamentoEstado,"CONFIRMADO_AUTOMATICAMENTE");assert.equal(order.estado,"PAGO");assert.equal(order.fulfillmentStatus,"AGUARDANDO_RECURSOS");const op=db.operations[order.operationId];assert.equal(op.financialRequired,true);assert.equal(op.financialCustomerId,f.customerId);const reserve=settlement.obterLedger().obterReserva({tenantId:f.tenant.id,operationId:op.financialOperationId});assert.equal(reserve.estado,"ATIVA");assert.equal(reserve.customerId,f.customerId);assert.equal(reserve.valorCentavos,2500);const balance=wallet.consultarCarteira(f.tenant.id,f.customerId).saldo;assert.equal(balance.disponivelCentavos,2500);assert.equal(balance.reservadoCentavos,2500);assert.equal(Object.values(db.pendingTasks).filter(x=>x.tenantId===f.tenant.id).length,0);assert.equal(fulfillment.cumprirPedidoPago(order.id,f.tenant.id).idempotente,true);const retryAfterReservation=createOrder(f,issued.codigo,"wallet-order-1");assert.equal(retryAfterReservation.idempotente,true);assert.equal(retryAfterReservation.pedido.id,order.id);});
test("revisão financeira conserva reserva sem operação associada",()=>{const f=fixture();wallet.depositarCarteira({tenantId:f.tenant.id,customerId:f.customerId,valorCentavos:3000,referenciaPagamento:"MPESA-ORPHAN-1",metodoPagamento:"MPESA",pagamentoVerificado:true,por:"admin",motivo:"Entrada conferida no histórico M-Pesa."});settlement.obterLedger().reservar({tenantId:f.tenant.id,customerId:f.customerId,operationId:"ORPHAN-FINANCIAL-OP",valorCentavos:1000});const issue=reviews.listar().find(x=>x.financialOperationId==="ORPHAN-FINANCIAL-OP");assert.ok(issue);assert.equal(issue.estado,"PENDENTE_REVISAO");assert.equal(issue.reserva.estado,"ATIVA");const result=reviews.reconciliar({tenantId:f.tenant.id,financialOperationId:"ORPHAN-FINANCIAL-OP",por:"admin",motivo:"Reserva sem operação; investigação em curso."});assert.equal(result.code,"FINANCIAL_REVIEW_STILL_PENDING");assert.equal(settlement.obterLedger().obterReserva({tenantId:f.tenant.id,operationId:"ORPHAN-FINANCIAL-OP"}).estado,"ATIVA");});
test("Master API inclui revisão financeira e depósito de carteira",()=>{const routes=fs.readFileSync(path.join(__dirname,"../src/automation/routes/adminRoutes.js"),"utf8");assert.match(routes,/router\.get\("\/financial-reviews"/);assert.match(routes,/router\.post\("\/wallets\/deposits"/);});

test("scripts inline de Master e checkout público têm sintaxe válida",()=>{
 const vm=require("node:vm");
 for(const [name,relative] of [["master","../master-admin/index.html"],["storefront","../storefront/index.html"]]){
  const html=fs.readFileSync(path.join(__dirname,relative),"utf8");
  const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length,1,name+" scripts");
  assert.doesNotThrow(()=>new vm.Script(scripts[0][1],{filename:name+".html"}));
 }
});

test("pedido de carteira sem Agent não é marcado como pago nem reserva saldo",()=>{const f=fixture(false);wallet.depositarCarteira({tenantId:f.tenant.id,customerId:f.customerId,valorCentavos:5000,referenciaPagamento:"MPESA-NO-DEVICE",metodoPagamento:"MPESA",pagamentoVerificado:true,por:"admin",motivo:"Entrada confirmada no histórico M-Pesa."});const store=storefront.configurarLoja(f.tenant.id,{slug:"wallet-no-device-"+seq,nome:"Wallet sem Agent",publicado:true,metodosPagamento:[{id:"wallet-method",tipo:"CARTEIRA_INTERNA",nome:"Carteira URSINHO X",ativo:true}]});const product=storefront.criarProduto(f.tenant.id,{nome:"Pacote 500 MB",precoMT:25,quantidadeMB:500,categoria:"MENSAL",ativo:true});f.slug=store.loja.slug;f.productId=product.produto.id;const code=identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid);const created=createOrder(f,code.codigo,"wallet-no-device-order");assert.equal(created.ok,true);assert.equal(created.pedido.pagamentoEstado,"RESERVA_CARTEIRA_PENDENTE");const order=db.storeOrders[created.pedido.id];order.destino="841234567";const result=fulfillment.cumprirPedidoPago(order.id,f.tenant.id);assert.equal(result.code,"DEVICE_NOT_ASSOCIATED");assert.equal(order.pagamentoEstado,"RESERVA_CARTEIRA_PENDENTE");assert.equal(wallet.consultarCarteira(f.tenant.id,f.customerId).saldo.disponivelCentavos,5000);assert.equal(wallet.consultarCarteira(f.tenant.id,f.customerId).saldo.reservadoCentavos,0);});


test("códigos WhatsApp têm limite de emissão e limpeza após 30 dias",()=>{
 const f=fixture();
 for(let i=0;i<5;i++)assert.equal(identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid).ok,true);
 assert.equal(identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid).code,"CHECKOUT_CODE_RATE_LIMITED");
 const now=Date.now();
 for(const token of Object.values(db.system.storefrontCheckoutTokens)){
  if(token.tenantId===f.tenant.id&&token.customerId===f.customerId){
   token.criadoEmMs=now-31*24*60*60*1000;
   token.expiraEmMs=now-31*24*60*60*1000;
  }
 }
 db.save();
 assert.equal(identity.criarCodigoLigacaoCheckout(f.tenant.id,f.jid).ok,true);
 assert.equal(Object.values(db.system.storefrontCheckoutTokens).filter(token=>
  token.tenantId===f.tenant.id&&token.customerId===f.customerId
 ).length,1);
});


test("comando WhatsApp privado liga o checkout ao customerId interno sem expor esse ID",async()=>{
 const f=fixture();
 const privateChat=require("../src/automation/services/tenantPrivateChatService");
 const sent=[];
 const sock={sendMessage:async(...args)=>sent.push(args)};
 const message={key:{remoteJid:f.jid,fromMe:false}};
 const handled=await privateChat.handle(sock,message,f.jid,"ligar checkout");
 assert.equal(handled,true);
 assert.equal(sent.length,1);
 assert.equal(sent[0][0],f.jid);
 assert.match(sent[0][1].text,/Código de ligação à loja/);
 const code=sent[0][1].text.match(/\b[A-F0-9]{12}\b/)?.[0];
 assert.ok(code);
 const resolved=identity.resolverCodigoLigacaoCheckout(f.tenant.id,code);
 assert.equal(resolved.ok,true);
 assert.equal(resolved.customerId,f.customerId);
 assert.equal(sent[0][1].text.includes(f.customerId),false);
 const hash=crypto.createHash("sha256").update(code).digest("hex");
 assert.ok(db.system.storefrontCheckoutTokens[hash]);
 assert.equal(db.system.storefrontCheckoutTokens[hash].customerId,f.customerId);
});
