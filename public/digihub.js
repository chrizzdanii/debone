(function(){
var H='https://debonedigital.com/';
var L=[['nin-verification','NIN verification'],['nin-slip','NIN slip download'],['bvn-verification','BVN verification'],['nin-modification','NIN modification'],['nin-date-of-birth-correction','Date of birth correction'],['nin-attestation','NIN attestation'],['nin-validation','NIN validation'],['nin-personalisation','NIN personalisation'],['ipe-clearance','IPE clearance'],['cac-tin-verification','CAC and TIN checks'],['vehicle-and-id-verification','ID and vehicle checks'],['nin-enrollment-booking','Book NIN enrolment'],['data-and-bills','Data and bills'],['send-money','Send money'],['register','Create free account'],['login','Log in']];
var b=document.createElement('button');b.type='button';b.className='dhx-btn';b.innerHTML='<i></i>Digital Hub';b.setAttribute('aria-expanded','false');
var d=document.createElement('dialog');d.className='dhx';d.setAttribute('aria-label','Debone Digital Hub services');
d.innerHTML='<button type="button" aria-label="Close">×</button><strong>Debone Digital Hub</strong><div>'+L.map(function(x,i){return '<a style="--i:'+i+'" href="'+H+x[0]+'">'+x[1]+'</a>'}).join('')+'</div>';
function set(o){o?d.show():d.close();b.setAttribute('aria-expanded',String(o))}
b.onclick=function(){set(!d.open)};d.querySelector('button').onclick=function(){set(false);b.focus()};
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&d.open){set(false);b.focus()}});
document.body.append(d,b);
if('IntersectionObserver' in window&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.remove('dh-in');io.unobserve(e.target)}})},{threshold:.15});
document.querySelectorAll('.dh-grid>*,.dh-list a').forEach(function(el){el.classList.add('dh-in');io.observe(el);requestAnimationFrame(function(){el.classList.add('dh-anim')})})}
var c=document.querySelector('.dh-card');
if(c&&matchMedia('(pointer:fine) and (prefers-reduced-motion:no-preference)').matches){var p=c.parentNode;
p.addEventListener('pointermove',function(e){var r=c.getBoundingClientRect();c.style.rotate=((e.clientX-r.left)/r.width-.5)+' '+(.5-(e.clientY-r.top)/r.height)+' 0 8deg'})}
})();
