"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
test("Tenant App apresenta carteiras e extratos via API do Tenant",()=>{
 const html=fs.readFileSync(path.join(__dirname,"../automation/painel/index.html"),"utf8");
 assert.match(html,/data-page="Wallet"/);
 assert.match(html,/id="pageWallet"/);
 assert.match(html,/\/carteiras/);
 assert.match(html,/openWalletStatement/);
 assert.match(html,/walletAvailableTotal/);
 const scriptStart=html.indexOf("<script");
 const scriptBodyStart=html.indexOf(">",scriptStart)+1;
 const scriptEnd=html.lastIndexOf("</script>");
 assert.ok(scriptStart>=0&&scriptEnd>scriptBodyStart,"Tenant panel script exists");
 assert.doesNotThrow(()=>new vm.Script(html.slice(scriptBodyStart,scriptEnd)),"Tenant panel JavaScript must parse");
});
