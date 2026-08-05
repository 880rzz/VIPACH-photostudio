/**
 * Colour-science regression test — a CPU port of SCIENCE_FS + COMPOSITE_FS.
 *
 * Keep this in sync with src/shaders.js. It asserts that measured real-world
 * surface colours land in the hue windows real Kodak Aerochrome produces:
 * foliage 300-360 (magenta/crimson), sky 190-250 (cyan-blue), skin 0-70.
 *
 *   node test/colour-science.test.mjs
 */
const P={irGain:1,vegSens:1,irFloor:.70,skyClarity:1,sat:1.06,roll:.72,coupling:.85,warmth:.35};
const s2l=c=>c<=.04045?c/12.92:Math.pow((c+.055)/1.055,2.4);
const l2s=c=>{c=Math.max(0,Math.min(1,c));return c<=.0031308?c*12.92:1.055*Math.pow(c,1/2.4)-.055};
const sm=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)};
const cl=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
const mix=(a,b,t)=>a+(b-a)*t;
const luma=([r,g,b])=>.2126*r+.7152*g+.0722*b;
function nirOf(lin){const[r,g,b]=lin,sum=r+g+b+1e-5,l=luma(lin);
 const rn=r/sum,gn=g/sum,bn=b/sum;
 // chlorophyll
 const exg=2*gn-rn-bn;
 let veg=sm(.03,.26,exg)*sm(0,.07,gn-rn)*(1-sm(.05,.30,bn-rn))*sm(.006,.05,l);
 veg=cl(veg*P.vegSens);
 const nirVeg=mix(.42,1.0,Math.pow(cl(g*2.2),.45));
 // organic / skin: melanin & haemoglobin are near-transparent in NIR
 const warmOrder=sm(.06,.16,rn-gn)*sm(.02,.07,gn-bn);
 const skin=warmOrder*sm(.10,.28,b/(r+1e-5))*sm(.012,.055,l);
 const nirSkin=mix(.50,.74,Math.pow(cl(l*3),.4));
 // generic dielectric
 let nb=mix(r,l,.35); nb=mix(nb,Math.sqrt(Math.max(nb,0)),.30)*P.irFloor;
 // sky / water: Rayleigh scattering is negligible in the IR
 const sky=sm(.02,.16,bn-rn)*sm(.01,.12,l);
 nb*=mix(1,.06,sky*P.skyClarity);
 let nir=mix(nb,nirSkin,skin*(1-veg));
 nir=mix(nir,nirVeg,veg);
 return{nir:Math.max(0,nir*P.irGain),veg,skin,sky};}
const cc=(x,g,p)=>{x=Math.max(x,1e-4);const e=Math.pow(2,(Math.log2(x)-p)*g+p);return e/(1+e*P.roll)};
function pipeline(hex){
 const lin=[0,2,4].map(i=>s2l(parseInt(hex.substr(i,2),16)/255));
 const o=nirOf(lin); let c=[o.nir,lin[0],lin[1]];
 let d=[cc(c[0],1.18,-1.55),cc(c[1],1.02,-1.35),cc(c[2],.94,-1.25)];
 const M=[[1,-.09,-.05],[-.11,1,-.07],[-.06,-.13,1]];
 const cp=M.map(r=>r[0]*d[0]+r[1]*d[1]+r[2]*d[2]);
 d=d.map((v,i)=>mix(v,cp[i],P.coupling));
 const t=sm(.15,.85,luma(d)),st=[.97,.98,1.06],ht=[1.05,1,.95];
 d=d.map((v,i)=>v*mix(st[i],ht[i],t));
 d[0]*=1+P.warmth*.06; d[2]*=1-P.warmth*.05;
 const ly=luma(d); d=d.map(v=>mix(ly,v,P.sat));
 return{rgb:d.map(v=>Math.round(l2s(v)*255)),o};}
const hue=([r,g,b])=>{const mx=Math.max(r,g,b),mn=Math.min(r,g,b),dd=mx-mn;if(!dd)return 0;
 let h=mx===r?((g-b)/dd+6)%6:mx===g?(b-r)/dd+2:(r-g)/dd+4;return Math.round(h*60)};
// expected hue windows for real Aerochrome, [min,max] degrees (null = no constraint)
const cases=[
 ['lombozat','2E5A1E',[300,360]],['fu','6EA83C',[300,360]],['tavaszi level','8FC94A',[300,360]],
 ['kek eg','4A8FE0',[190,250]],['zenit eg','2B6FD4',[190,250]],['felho','E8ECF2',null],
 ['bor vilagos','E0B49A',[0,70]],['bor sotet','6B4632',[0,70]],['piros auto','C81E1E',[40,110]],
 ['aszfalt','4A4A4C',null],['feher fal','F0EFEA',null],['sarga tabla','E6C21F',null],['viz','2A4A63',[190,280]]];
let fail=0;
for(const[k,v,exp]of cases){const p=pipeline(v),h=hue(p.rgb);
 let st='';
 if(exp){const ok=h>=exp[0]&&h<=exp[1]; if(!ok){fail++;st=`  <-- VART ${exp[0]}-${exp[1]}`;}else st='  ok';}
 console.log(k.padEnd(14),'rgb('+p.rgb.map(x=>String(x).padStart(3)).join(',')+')','hue='+String(h).padStart(3),
  'veg='+p.o.veg.toFixed(2),'skin='+p.o.skin.toFixed(2),'sky='+p.o.sky.toFixed(2),'nir='+p.o.nir.toFixed(2),st);}
// Shadow-blowout regression: warm dark pixels must not glow red. Channel ratios
// are reflectance ratios and say nothing about incident light, so an unlit warm
// pixel used to be read as brightly lit skin.
for(const t of [[17,9,5],[74,67,62],[8,8,8],[30,26,22]]){
  const hexv=t.map(v=>v.toString(16).padStart(2,'0')).join('');
  const o=pipeline(hexv).rgb;
  const inLum=0.299*t[0]+0.587*t[1]+0.114*t[2];
  const ok=Math.max(...o)<inLum*3.2+40;
  if(!ok) fail++;
  console.log('sotet pixel'.padEnd(14),'rgb('+t.join(',')+') -> rgb('+o.join(',')+')',ok?'  ok':'  <-- KIEGES');
}
console.log(fail?`\n${fail} HIBA`:'\nMinden teszt atment');
