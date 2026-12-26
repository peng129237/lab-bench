/* No server account. Only the encrypted snapshot and key metadata live in IndexedDB.
 * The default key is device-local. A user-selected passphrase replaces it with a
 * derived key which is only held in memory for the unlocked session. */
(function(root) {
  "use strict";
  const T=root.LabTransfer;
  const encoder=new TextEncoder(), decoder=new TextDecoder();
  const namespace="LabBenchPocket-v1";
  let db, revision=null, key=null, salt=null, chain=Promise.resolve(), locked=false, suspended=null;
  function connect(){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(namespace,1);
      request.onupgradeneeded=()=>request.result.createObjectStore("workspace");
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(Error("请关闭其他 LabBench 手机页后重试"));
      request.onsuccess=()=>{
        db=request.result;
        db.onversionchange=()=>db.close();
        resolve(db);
      };
    });
  }
  function read(){
    return new Promise((resolve,reject)=>{
      const r=db.transaction("workspace").objectStore("workspace").get("state");
      r.onsuccess=()=>resolve(r.result);
      r.onerror=()=>reject(r.error);
    });
  }
  function commit(row){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("workspace","readwrite");
      const store=tx.objectStore("workspace"), current=store.get("state");
      let conflict=false;
      current.onsuccess=()=>{
        if ((current.result?.rev || null)!==revision) { conflict=true; tx.abort(); return; }
        if(row) store.put(row,"state");
        else store.delete("state");
      };
      tx.onabort=()=>reject(conflict ? Error("另一页面已更改本机记录。请先导出当前速记，再重新打开此页。") :
        Error("写入失败，请检查本机可用空间和浏览器存储权限"));
      tx.oncomplete=()=>{ revision=row?.rev || null; resolve(); };
    });
  }
  const localKey=()=>crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  async function load(pass) {
    if (!crypto?.subtle || !root.indexedDB) throw Error("此浏览器不支持加密存储，请使用 HTTPS 和常规浏览窗口");
    if (!db) await connect();
    const row=suspended||await read();
    revision=row?.rev || null; salt=row?.salt || null;
    if(!row){ key=await localKey(); locked=false; return null; }
    locked=true; key=null;
    if (row.version!==1) throw Error("该工作区需升级应用才能打开");
    if (salt && pass==null) return null;
    const candidate=salt ? await T.derive(pass,salt) : row.key;
    try {
      const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:row.iv},candidate,row.encrypted);
      const state=JSON.parse(decoder.decode(plain));
      if(state?.schema!==1) throw Error();
      key=candidate; locked=false; suspended=null; return state;
    } catch {throw Error(salt ? "口令不符或本机记录已损坏" : "无法打开本机工作区，请保留当前数据");}
  }
  async function suspend(state){
    // No disk write is required to lock a stale or over-quota workspace.
    await chain.catch(()=>{});
    if(!salt || !key)throw Error("请先设置本机口令");
    const iv=T.bytes(12), plain=encoder.encode(JSON.stringify(state));
    const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,plain);
    suspended={version:1,iv,encrypted,rev:revision,salt};
    locked=true;key=null;
  }
  function save(state,newPass){
    const plain=encoder.encode(JSON.stringify(state));
    const write=async()=>{
      if (locked || !key) throw Error("本机工作区未解锁");
      const change=newPass!==undefined;
      const nextSalt=change ? (newPass ? T.bytes(16):null):salt;
      const nextKey=change ? (nextSalt ? await T.derive(newPass,nextSalt) : await localKey()) : key;
      const iv=T.bytes(12);
      const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},nextKey,plain);
      const row={version:1,rev:T.hex(16),salt:nextSalt,iv,encrypted};
      if (!nextSalt) row.key=nextKey;
      await commit(row);
      key=nextKey; salt=nextSalt;
    };
    chain=chain.catch(()=>{}).then(write);
    return chain;
  }
  async function clear(){
    await chain.catch(()=>{});
    await commit(null);
    locked=true; key=null; salt=null; suspended=null;
  }
  root.LabVault={load,save,suspend,clear,get locked(){return locked;},get protected(){return Boolean(salt);}};
})(globalThis);
