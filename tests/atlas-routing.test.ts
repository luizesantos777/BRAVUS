import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@libsql/client';
import { PortalStore } from '../server/store.ts';
import { libsqlDatabase } from '../server/turso-database.ts';
import { createArchive, restoreArchive } from '../server/backups.ts';
import { attendantCheckoutUrl } from '../src/checkout-link.ts';

for(const driver of ['sqlite','libsql'] as const)test(driver+': Atlas salva e restaura domínio sem alterar contas existentes',async()=>{
 const store=await (driver==='sqlite'?PortalStore.open(':memory:'):PortalStore.open(libsqlDatabase(createClient({url:':memory:',intMode:'number'}))));
 const restored=await PortalStore.open(':memory:');try{
  const a=await store.createAttendant('Atlas teste',5000),other=await store.createPartner('Outro checkout');
  await store.adminSetRouting(other.id,{checkoutDomain:'biotwo',gatewayProvider:'beehive'});
  await store.adminSetRouting(a.id,{checkoutDomain:'atlas',gatewayProvider:'beehive'});
  assert.equal((await store.profile({id:a.id})).checkoutDomain,'atlas');
  assert.equal((await store.checkoutAttendant(a.id))?.checkoutDomain,'atlas');
  assert.equal((await store.adminDashboard()).attendants.find(x=>x.id===a.id)?.checkoutDomain,'atlas');
  assert.equal(attendantCheckoutUrl(a.id,'attendant','atlas'),'https://atlasuniformes.online/a/'+a.id);
  await restoreArchive(await createArchive(store),restored);
  assert.equal((await restored.profile({id:a.id})).checkoutDomain,'atlas');
  assert.equal((await restored.profile({id:other.id})).checkoutDomain,'biotwo');
  await store.adminSetRouting(a.id,{checkoutDomain:'bravus',gatewayProvider:''});
  assert.equal((await store.profile({id:a.id})).checkoutDomain,'bravus');
 }finally{store.close();restored.close();}
});
