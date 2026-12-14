import {start} from './app.js';
import {createSync} from './sync.js';
// Static (GitHub Pages) login: the roster ships only as roster.enc.json,
// encrypted with AES-GCM under a key derived from the admin password
// (PBKDF2-SHA256). scripts/encrypt-roster.js produces that file.
const el=id=>document.getElementById(id);
const form=el('login-form');
const note=el('login-note');
const submit=form.querySelector('button');
const syncKey='hamdel-signout';
const sessionKey='hamdel-session';
const lifetime=12*60*60*1000;
let signedIn=false;
const fromB64=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
const toB64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)));
window.addEventListener('storage',event=>{
  if(event.key===syncKey) location.reload();
});
function savedKey() {
  try {
    const saved=JSON.parse(localStorage.getItem(sessionKey)||'null');
    if(saved&&typeof saved.k==='string'&&saved.exp>Date.now())return saved;
    localStorage.removeItem(sessionKey);
  } catch {}
  return null;
}
async function deriveKey(password,box) {
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:fromB64(box.salt),iterations:box.iter},
    material,{name:'AES-GCM',length:256},true,['decrypt']);
}
async function openEvent(password) {
  if(signedIn)return;
  const saved=password===undefined?savedKey():null;
  if(password===undefined&&!saved)return;
  submit.disabled=true;
  note.textContent='در حال بررسی دسترسی…';
  try {
    if(!crypto?.subtle)throw Error('Web Crypto unavailable (needs HTTPS)');
    const res=await fetch('roster.enc.json',{cache:'no-store'});
    if(!res.ok)throw Error('Roster unavailable');
    const box=await res.json();
    const key=saved
      ? await crypto.subtle.importKey('raw',fromB64(saved.k),'AES-GCM',true,['decrypt'])
      : await deriveKey(password,box);
    let plain;
    try {
      plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromB64(box.iv)},key,fromB64(box.ct));
    } catch {
      try{localStorage.removeItem(sessionKey)}catch{}
      note.textContent=saved?'':'رمز مدیر درست نیست.';
      el('password').focus();
      return;
    }
    // Either the bare roster array, or {roster, sync} when attendance is shared.
    const data=JSON.parse(new TextDecoder().decode(plain));
    const roster=Array.isArray(data)?data:data?.roster;
    if(!Array.isArray(roster))throw Error('Invalid roster');
    if(!saved) {
      const raw=await crypto.subtle.exportKey('raw',key);
      try{localStorage.setItem(sessionKey,JSON.stringify({k:toB64(raw),exp:Date.now()+lifetime}))}catch{}
    }
    el('password').value='';
    let sync=null;
    if(data?.sync) {
      note.textContent='در حال همگام‌سازی حضورها…';
      sync=createSync(data.sync,'dekaclub-roster-v2');
      await sync.init();
    }
    note.textContent='';
    start(roster);
    sync?.run();
    signedIn=true;
    document.body.classList.remove('locked');
  } catch(error) {
    note.textContent='دریافت اطلاعات ممکن نشد. دوباره تلاش کنید.';
    console.error(error);
  } finally {submit.disabled=false}
}
form.addEventListener('submit',event=>{
  event.preventDefault();
  if(!submit.disabled)openEvent(el('password').value);
});
el('logout').onclick=()=>{
  try{localStorage.removeItem(sessionKey)}catch{}
  try{localStorage.setItem(syncKey,String(Date.now()))}catch{}
  location.reload();
};
openEvent();
