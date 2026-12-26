// Your own photo (assets/gallery/...) replaces the sample as soon as it is uploaded.
document.querySelectorAll('img[data-own]').forEach(function(i){var p=new Image();p.onload=function(){i.src=p.src;var c=i.parentNode.querySelector('figcaption');if(c)c.remove()};p.src=i.dataset.own});
if('IntersectionObserver' in window&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
var o=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('cv-show');e.target.classList.remove('cv-wait');o.unobserve(e.target)}})});
document.querySelectorAll('.cv-r').forEach(function(el,n){el.style.transitionDelay=(n%3)*.12+'s';el.classList.add('cv-wait');o.observe(el)})}
document.querySelectorAll('.cv-bento li').forEach(function(l){l.addEventListener('pointermove',function(e){var r=l.getBoundingClientRect();l.style.setProperty('--x',e.clientX-r.left+'px');l.style.setProperty('--y',e.clientY-r.top+'px')})});
