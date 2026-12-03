const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process'),net=require('net');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rk-admin-verify-'));
 const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))});s.on('error',reject)});
 const base=`http://127.0.0.1:${port}`;
 const serverProcess=spawn(process.execPath,['server.js'],{cwd:__dirname,env:{...process.env,PORT:String(port),APP_URL:base,DATA_FILE:path.join(dir,'data.json'),ADMIN_EMAIL:'admin@adminverify.test',ADMIN_PASSWORD:'AdminPass123',NODE_ENV:'test',REQUIRE_PERSISTENT_STORAGE:'false'},stdio:['ignore','pipe','pipe']});let logs='';serverProcess.stdout.on('data',x=>logs+=x);serverProcess.stderr.on('data',x=>logs+=x);
 try{
  for(let i=0;i<80;i++){if(serverProcess.exitCode!==null)throw Error(logs);try{if((await fetch(base+'/health')).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
  const post=async(route,b,c)=>fetch(base+'/api/'+route,{method:'POST',headers:{'content-type':'application/json',...(c?{cookie:c}:{})},body:JSON.stringify(b)});
  const cookie=r=>r.headers.get('set-cookie').split(';')[0];
  const state=async c=>(await fetch(base+'/api/state',{headers:{cookie:c}})).json();
  let r=await post('login',{email:'admin@adminverify.test',password:'AdminPass123'});assert.equal(r.status,200);const admin=cookie(r);
  const reg=async(name,email,phone,ref)=>{const z=await post('register',{name,email,phone,password:'StrongPass123',ref});assert.equal(z.status,200,await z.text());return cookie(z)};
  const top=await reg('Level 3','l3@adminverify.test','9876510001','ADMIN0'),topState=await state(top);
  const middle=await reg('Level 2','l2@adminverify.test','9876510002',topState.me.ref),middleState=await state(middle);
  const ref=await reg('Referrer','ref@adminverify.test','9876510003',middleState.me.ref),refState=await state(ref);
  const target=await reg('Target','target@adminverify.test','9876510004',refState.me.ref),targetState=await state(target);
  const beforeAdmin=await state(admin),beforePays=beforeAdmin.db.pays.length,beforeRevenue=beforeAdmin.db.revenue;
  r=await post('admin/user',{id:targetState.me.id,action:'verify'},admin);assert.equal(r.status,200,await r.text());
  let rs=await state(ref),ms=await state(middle),ts=await state(top),us=await state(target),as=await state(admin);
  assert.equal(rs.me.referralUnlock.verified,1,'admin verified referral must count for referrer');
  assert.equal(rs.me.wallet.balance,100,'direct referrer receives L1 commission');
  assert.equal(ms.me.wallet.balance,10,'level 2 referrer receives L2 commission');
  assert.equal(ts.me.wallet.balance,2,'level 3 referrer receives L3 commission');
  assert.equal(us.me.task!==null,true,'admin verified target task is unlocked');
  assert.equal(as.db.pays.length,beforePays,'admin verification must not create a payment row');
  assert.equal(as.db.revenue,beforeRevenue,'admin verification must not affect payment revenue');
  assert.equal(rs.me.wallet.entries.filter(x=>x.kind==='referral').length,1,'single referral commission entry');
  r=await post('admin/user',{id:targetState.me.id,action:'verify'},admin);assert.equal(r.status,200);
  rs=await state(ref);assert.equal(rs.me.wallet.balance,100,'repeated admin verify must not duplicate commission');
  // An admin-verified unlock cannot subsequently be charged as a second UTR payment.
  await post('admin/payment',{slot:0,upi:'test@upi',payee:'Test Payee',qr:'data:image/png;base64,aGVsbG8='},admin);
  await post('admin/settings',{telegramJoin:'https://t.me/test',telegramSupport:'https://t.me/test',authSupport:'https://t.me/test',upiOpenApp:true,paymentMode:'qr'},admin);
  r=await post('pay',{slot:0,utr:'ABC123456789'},target);assert.equal(r.status,400,'admin-verified target cannot submit a second payment');
  // Change Referral: re-parent only the selected root; preserve its complete existing subtree and old reward history.
  const oldParent=await reg('Old Parent','oldparent@adminverify.test','9876510101',topState.me.ref);
  const oldState=await state(oldParent);
  const newParent=await reg('New Parent','newparent@adminverify.test','9876510102',topState.me.ref);
  const newState=await state(newParent);
  const moved=await reg('Moved Root','moved@adminverify.test','9876510103',oldState.me.ref);
  const movedState=await state(moved);
  const downline=await reg('Existing Downline','downline@adminverify.test','9876510104',movedState.me.ref);
  const childState=await state(downline);
  // Verify a UTR payment while the old chain is active; its historical commission must stay with old referrers.
  r=await post('pay',{slot:0,utr:'MOVED123456789'},moved);const movedPayJson=await r.json();assert.equal(r.status,200,JSON.stringify(movedPayJson));const movedPayment=movedPayJson.payment;
  r=await post('admin/pay',{id:movedPayment.id,status:'Verified'},admin);assert.equal(r.status,200,await r.text());
  let oldAfter=await state(oldParent);assert.equal(oldAfter.me.wallet.balance,100,'old referrer receives the pre-change payment commission');
  r=await post('admin/user',{id:movedState.me.id,action:'change-referral',referralCode:newState.me.ref},admin);assert.equal(r.status,200,await r.text());
  const movedAfter=await state(moved),childAfter=await state(downline);let newAfter=await state(newParent);
  assert.equal(movedAfter.me.refBy,newState.me.id,'moved root should point to new referrer');
  assert.equal(childAfter.me.refBy,movedState.me.id,'existing child must remain under moved root');
  assert.equal((await state(oldParent)).me.referralUnlock.verified,0,'old referrer direct verified count must no longer include moved root');
  assert.equal(newAfter.me.referralUnlock.verified,1,'new referrer inherits the verified referral count after re-parenting');
  assert.equal(newAfter.me.wallet.balance,0,'new referrer must not receive old payment rewards retroactively');
  assert.equal((await state(oldParent)).me.wallet.balance,100,'old referral payment history and money remain with old referrer');
  // A future admin unlock follows the new parent chain.
  r=await post('admin/user',{id:childState.me.id,action:'verify'},admin);assert.equal(r.status,200,await r.text());
  newAfter=await state(newParent);oldAfter=await state(oldParent);
  assert.equal(newAfter.me.wallet.balance,10,'new referrer receives the future Level 2 reward from its new chain');
  assert.equal(oldAfter.me.wallet.balance,100,'old referrer receives no future reward');
  // Cycle prevention: moving the root below one of its own descendants is rejected.
  r=await post('admin/user',{id:movedState.me.id,action:'change-referral',referralCode:childState.me.ref},admin);assert.equal(r.status,409,'circular referral chain must be rejected');
  console.log('Admin Verify Unlock referral integration: OK (L1/L2/L3 commissions, verified referral count, task activation, cash-only overview, idempotency, duplicate payment prevention).');
 }finally{serverProcess.kill('SIGTERM');await new Promise(r=>serverProcess.once('exit',r));fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
