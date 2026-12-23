(function(){if(!('IntersectionObserver' in window)||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('dh-show');e.target.classList.remove('dh-hide');io.unobserve(e.target)}})},{threshold:.1});
document.querySelectorAll('.dh-split>*,.dh-card').forEach(function(el){el.classList.add('dh-hide');io.observe(el)})})();
