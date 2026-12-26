// Your own photo (assets/gallery/...) replaces the sample as soon as it is uploaded.
document.querySelectorAll('img[data-own]').forEach(function(i){var p=new Image();p.onload=function(){i.src=p.src;var c=i.parentNode.querySelector('figcaption');if(c)c.remove()};p.src=i.dataset.own});
if('IntersectionObserver' in window&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
var o=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('cv-show');e.target.classList.remove('cv-wait');o.unobserve(e.target)}})});
document.querySelectorAll('.cv-grid li,.cv-gal figure').forEach(function(el){el.classList.add('cv-wait');o.observe(el)})}
