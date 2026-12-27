(function () {
  'use strict';

  var view = document.getElementById('view');
  var crumb = document.getElementById('crumb');
  var side = document.getElementById('side');
  var scrim = document.getElementById('scrim');
  var burger = document.getElementById('burger');
  var me = null;
  var ADMIN_VIEWS = ['courses', 'users', 'payments', 'announce'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function naira(n) { return '₦' + Number(n || 0).toLocaleString('en-US'); }
  function fmt(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function isAdmin() { return me && me.role === 'admin'; }

  async function api(url, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    init.signal = AbortSignal.timeout(opts.timeout || 15000);
    var res;
    try { res = await fetch(url, init); }
    catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new Error('The DEBONE server took too long to respond. Please retry.');
      throw new Error('Could not connect to the DEBONE server. Check the Vercel deployment and try again.');
    }
    if (res.status === 401) { location.replace('/staff-login'); throw new Error('Please log in.'); }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { var e = new Error(data.error || 'Something went wrong.'); e.status = res.status; throw e; }
    return data;
  }
  function toast(msg, kind) {
    var host = document.getElementById('toasts');
    var t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.textContent = msg;
    host.appendChild(t);
    requestAnimationFrame(function () { requestAnimationFrame(function () { t.classList.add('show'); }); });
    setTimeout(function () { t.classList.remove('show'); setTimeout(function () { t.remove(); }, 600); }, 3800);
  }
  function setView(html) {
    if (window.DLive && DLive.silent && /class="skeleton"/.test(html)) return;
    view.innerHTML = html;
    view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
  }
  function head(eyebrow, title, sub) {
    return '<header class="view-head"><p class="eyebrow">' + esc(eyebrow) + '</p><h1>' + esc(title) + '</h1>' + (sub ? '<p class="muted">' + esc(sub) + '</p>' : '') + '</header>';
  }
  function denied() { setView(head('Restricted', 'Not available') + '<div class="empty-state">Only administrators can open this section.</div>'); }
  function courseOptions(courses, selected) {
    return courses.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === selected ? ' selected' : '') + '>' + esc(c.title) + '</option>'; }).join('');
  }
  function bindForm(selector, fn) {
    var f = view.querySelector(selector);
    if (!f) return;
    f.addEventListener('submit', async function (e) {
      e.preventDefault();
      var btn = f.querySelector('button[type=submit]');
      if (btn) { btn.disabled = true; }
      try { await fn(f); } catch (err) { toast(err.message, 'err'); }
      finally { if (btn) btn.disabled = false; }
    });
  }
  function fv(f, name) { return f.elements[name] ? f.elements[name].value.trim() : ''; }

  async function allCourses() { return (await api('/api/courses')).courses; }

  /* ---------- Overview ---------- */
  async function renderOverview() {
    crumb.textContent = 'Overview';
    if (window.DOverview) {
      view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
      return DOverview.admin(view, { me: me, isAdmin: isAdmin(), api: api });
    }
    var o = await api('/api/staff/overview');
    var cards = [
      ['Students', o.students], ['Instructors', o.instructors], ['Courses', o.courses],
      ['Live now', o.liveNow], ['Need marking', o.pendingGrading]
    ];
    if (isAdmin()) {
      cards.splice(3, 0, ['Active enrolments', o.enrollments]);
      cards.push(['Revenue', naira(o.revenue)]);
    }
    setView(head('Dashboard', 'Overview', 'Everything that needs your attention today.') +
      '<section class="kpis stagger">' + cards.map(function (c) {
        return '<div class="stat-card"><span>' + esc(c[0]) + '</span><b>' + (typeof c[1] === 'number' ? c[1].toLocaleString('en-US') : esc(c[1])) + '</b></div>';
      }).join('') + '</section>' +
      '<div class="two"><section class="panel"><p class="eyebrow">Quick actions</p><h2>Start here</h2>' +
        '<div class="btn-row" style="margin-top:18px"><a class="btn btn-solid btn-sm" href="#live">Schedule a live class</a>' +
        '<a class="btn btn-ghost btn-sm" href="#assignments">Create an assignment</a>' +
        (isAdmin() ? '<a class="btn btn-ghost btn-sm" href="#courses">Add a course</a>' : '') + '</div></section>' +
      '<section class="panel"><p class="eyebrow">Your role</p><h2>' + (isAdmin() ? 'Administrator' : 'Instructor') + '</h2>' +
        '<p class="muted" style="margin-top:12px">' + (isAdmin() ? 'You can manage courses, users, payments and announcements, as well as live classes and marking.' : 'You can run live classes, moderate the class chat, and mark assignments.') + '</p></section></div>');
  }

  /* ---------- Live classes (v50 redesign) ---------- */
  var liveTab = 'all';
  var ICON = {
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/></svg>',
    pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/></svg>',
    yt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="4"/><path d="M10 9.5l4.5 2.5-4.5 2.5z"/></svg>',
    rec: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    empty: '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="16" width="38" height="32" rx="7"/><path d="M44 28l14-8v24l-14-8"/><circle cx="25" cy="32" r="5"/></svg>'
  };
  function toLocalInput(v) {
    if (!v) return '';
    if (/Z$|[+-]\d\d:\d\d$/.test(v)) {
      var d = new Date(v); if (isNaN(d)) return '';
      var p = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    return String(v).slice(0, 16);
  }
  function countUp(el) {
    var end = Number(el.getAttribute('data-n')) || 0;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !end || (window.DLive && DLive.silent)) { el.textContent = end; return; }
    var t0 = null;
    (function step(ts) {
      if (!t0) t0 = ts;
      var p = Math.min((ts - t0) / 900, 1);
      el.textContent = Math.round(end * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    })(performance.now());
  }
  function dueNow(s) {
    if (s.status !== 'scheduled' || !s.startsAt) return false;
    var t = new Date(s.startsAt).getTime();
    return !isNaN(t) && Date.now() >= t - 10 * 60000 && Date.now() <= t + (s.durationMinutes || 120) * 60000;
  }
  function lessonLabel(s, lessonsByCourse) {
    if (!s.lessonId) return '';
    var list = lessonsByCourse[s.courseId] || [];
    var i = list.findIndex(function (l) { return l.id === s.lessonId; });
    return i < 0 ? '' : 'Lesson ' + (i + 1) + ': ' + list[i].title;
  }
  function lessonOptions(lessons, selected) {
    return '<option value="">Not linked to a lesson</option>' + lessons.map(function (l, i) {
      return '<option value="' + esc(l.id) + '"' + (l.id === selected ? ' selected' : '') + '>Lesson ' + (i + 1) + ': ' + esc(l.title) + '</option>';
    }).join('');
  }

  async function renderLive() {
    crumb.textContent = 'Live classes';
    // One compact staff request replaces the course list plus N full-course requests.
    var payload = await api('/api/staff/teaching-overview');
    var courses = payload.courses || [];
    var sessions = payload.sessions || [];
    var lessonsByCourse = payload.lessonsByCourse || {};
    sessions.sort(function (a, b) { return (b.startsAt || '').localeCompare(a.startsAt || ''); });
    var firstCourse = courses[0] ? courses[0].id : '';

    setView('<div class="lv">' +
      '<section class="lv-hero"><div class="lv-hero-row"><div><p class="eyebrow">Teaching</p><h1>Live <span>classes</span></h1>' +
        '<p class="muted">Schedule a class, link it to a lesson, go live with one tap, and keep the class chat tidy.</p></div>' +
        '<button class="btn btn-solid lv-cta" type="button" id="lv-new">' + ICON.plus + 'Schedule a class</button></div></section>' +
      '<div id="lv-room"></div>' +
      '<div class="lv-stats" id="lv-stats"></div>' +
      '<div class="lv-grid">' +
        '<aside class="lv-compose" id="lv-compose"><h2><small>New session</small>Schedule a class</h2>' +
        '<form id="session-form" class="lv-form" autocomplete="off">' +
          '<div class="lv-sec"><h3><em>1</em>What is it about</h3>' +
            '<div class="lv-f"><label>Course</label><select class="input" name="courseId" required>' + courseOptions(courses, firstCourse) + '</select></div>' +
            '<div class="lv-f"><label>Lesson it belongs to</label><select class="input" name="lessonId">' + lessonOptions(lessonsByCourse[firstCourse] || [], '') + '</select>' +
              '<span class="lv-hint">Students unlock the next lesson after this live class (or its recording) and the lesson assignment are done.</span></div>' +
            '<div class="lv-f"><label>Title</label><div class="lv-ico">' + ICON.pen + '<input class="input with-ico" name="title" required maxlength="120" placeholder="e.g. Week 3: Reading charts"></div></div></div>' +
          '<div class="lv-sec"><h3><em>2</em>When</h3>' +
            '<div class="lv-f"><label>Date and time</label><div class="lv-ico">' + ICON.cal + '<input class="input with-ico" type="datetime-local" name="startsAt"></div></div>' +
            '<div class="lv-f"><label>Class length (minutes)</label><div class="lv-chips" id="lv-len">' +
              [60, 90, 120, 180].map(function (n) { return '<button type="button" class="lv-chip' + (n === 120 ? ' on' : '') + '" data-len="' + n + '">' + n + '</button>'; }).join('') + '</div>' +
              '<input class="input" type="number" min="15" max="600" name="durationMinutes" value="120"></div>' +
            '<div class="lv-f"><label>Status</label><div class="lv-seg" data-v="scheduled" id="lv-seg"><span class="pill"></span>' +
              [['scheduled', 'Scheduled'], ['live', 'Live now'], ['ended', 'Ended']].map(function (x) { return '<input type="radio" name="status" id="st-' + x[0] + '" value="' + x[0] + '"' + (x[0] === 'scheduled' ? ' checked' : '') + '><label for="st-' + x[0] + '">' + x[1] + '</label>'; }).join('') + '</div></div></div>' +
          '<div class="lv-sec"><h3><em>3</em>Links</h3>' +
            '<div class="lv-f"><label>Video room link</label><div class="lv-ico">' + ICON.video + '<input class="input with-ico" name="joinUrl" type="url" placeholder="Google Meet or Zoom link"></div></div>' +
            '<div class="lv-f"><label>YouTube live link</label><div class="lv-ico">' + ICON.yt + '<input class="input with-ico" name="youtubeUrl" placeholder="https://www.youtube.com/watch?v=…"></div><span class="lv-hint">Students watch this inside their dashboard.</span></div>' +
            '<div class="lv-f"><label>Recording link</label><div class="lv-ico">' + ICON.rec + '<input class="input with-ico" name="recordingUrl" placeholder="YouTube link of the recording"></div><span class="lv-hint">Add it after the class. Students who missed it watch it from their lesson.</span></div></div>' +
          '<button class="btn btn-solid lv-save" type="submit"><span>Save class</span></button>' +
        '</form></aside>' +
        '<section class="lv-main"><div class="lv-bar"><div class="lv-tabs" id="lv-tabs"><span class="ind"></span></div>' +
          '<input class="input lv-search" id="lv-search" type="search" placeholder="Search classes…" aria-label="Search classes"></div>' +
          '<div id="lv-list"></div></section>' +
      '</div></div>');

    var form = view.querySelector('#session-form');
    var seg = view.querySelector('#lv-seg');
    var query = '';

    /* --- form behaviour --- */
    form.elements.courseId.addEventListener('change', function () {
      form.elements.lessonId.innerHTML = lessonOptions(lessonsByCourse[form.elements.courseId.value] || [], '');
    });
    form.querySelectorAll('input[name=status]').forEach(function (r) { r.addEventListener('change', function () { seg.setAttribute('data-v', r.value); }); });
    form.querySelectorAll('[data-len]').forEach(function (b) {
      b.addEventListener('click', function () {
        form.elements.durationMinutes.value = b.getAttribute('data-len');
        form.querySelectorAll('[data-len]').forEach(function (x) { x.classList.toggle('on', x === b); });
      });
    });
    form.elements.durationMinutes.addEventListener('input', function () {
      form.querySelectorAll('[data-len]').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-len') === form.elements.durationMinutes.value); });
    });
    var saveBtn = form.querySelector('.lv-save');
    saveBtn.addEventListener('pointerdown', function (e) {
      var r = saveBtn.getBoundingClientRect(), d = Math.max(r.width, r.height), rip = document.createElement('i');
      rip.className = 'rip'; rip.style.cssText = 'width:' + d + 'px;height:' + d + 'px;left:' + (e.clientX - r.left - d / 2) + 'px;top:' + (e.clientY - r.top - d / 2) + 'px';
      saveBtn.appendChild(rip); setTimeout(function () { rip.remove(); }, 700);
    });
    view.querySelector('#lv-new').addEventListener('click', function () {
      var box = view.querySelector('#lv-compose'); box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(function () { form.elements.title.focus({ preventScroll: true }); }, 450);
    });
    bindForm('#session-form', async function (f) {
      var body = { courseId: fv(f, 'courseId'), lessonId: fv(f, 'lessonId'), title: fv(f, 'title'), startsAt: fv(f, 'startsAt'),
        status: f.querySelector('input[name=status]:checked').value, joinUrl: fv(f, 'joinUrl'), youtubeUrl: fv(f, 'youtubeUrl'),
        recordingUrl: fv(f, 'recordingUrl'), durationMinutes: fv(f, 'durationMinutes') };
      var r = await api('/api/staff/sessions', { method: 'POST', body: body });
      toast('Class saved.');
      saveBtn.classList.add('ok'); saveBtn.querySelector('span').textContent = 'Saved ✓';
      setTimeout(function () { saveBtn.classList.remove('ok'); saveBtn.querySelector('span').textContent = 'Save class'; }, 1600);
      var courseTitle = (courses.find(function (c) { return c.id === body.courseId; }) || {}).title || '';
      r.session.courseTitle = courseTitle; sessions.unshift(r.session);
      f.elements.title.value = ''; f.elements.youtubeUrl.value = ''; f.elements.joinUrl.value = ''; f.elements.recordingUrl.value = '';
      draw(r.session.id);
    });

    /* --- list --- */
    var TABS = [['all', 'All'], ['live', 'Live now'], ['scheduled', 'Upcoming'], ['ended', 'Ended']];
    function counts() {
      var n = { all: sessions.length, live: 0, scheduled: 0, ended: 0 };
      sessions.forEach(function (s) { n[s.status] = (n[s.status] || 0) + 1; });
      return n;
    }
    function drawStats(first) {
      var n = counts(), att = sessions.reduce(function (t, s) { return t + (s.attendees || 0); }, 0);
      view.querySelector('#lv-stats').innerHTML = [
        ['is-live', 'Live now', n.live], ['is-up', 'Upcoming', n.scheduled], ['is-end', 'Completed', n.ended], ['is-att', 'Check-ins', att]
      ].map(function (x, i) { return '<div class="lv-stat ' + x[0] + '" style="--i:' + i + '"><span><i class="dot"></i>' + x[1] + '</span><b data-n="' + x[2] + '">0</b></div>'; }).join('');
      view.querySelectorAll('#lv-stats [data-n]').forEach(first ? countUp : function (el) { el.textContent = el.getAttribute('data-n'); });
    }
    function drawTabs() {
      var n = counts(), box = view.querySelector('#lv-tabs');
      box.querySelectorAll('button').forEach(function (b) { b.remove(); });
      TABS.forEach(function (t) {
        var b = document.createElement('button');
        b.type = 'button'; b.setAttribute('data-tab', t[0]); b.className = liveTab === t[0] ? 'on' : '';
        b.innerHTML = esc(t[1]) + '<sup>' + (n[t[0]] || 0) + '</sup>';
        b.addEventListener('click', function () { liveTab = t[0]; drawTabs(); drawList(); });
        box.appendChild(b);
      });
      var on = box.querySelector('button.on'), ind = box.querySelector('.ind');
      if (on) { ind.style.width = on.offsetWidth + 'px'; ind.style.transform = 'translateX(' + on.offsetLeft + 'px)'; }
    }
    function lifeRail(s) {
      var rec = !!(s.recordingRaw || s.r2Uploaded);
      var at = s.status === 'live' ? 1 : s.status === 'ended' ? (rec ? 3 : 2) : 0;
      return '<ol class="lv-life" aria-label="Class stage">' + [['Scheduled', 'Students see it locked'], ['Live', 'Join button opens'], ['Ended', 'Recording needed'], ['Recorded', 'Students can catch up']].map(function (x, i) {
        return '<li class="' + (i < at ? 'past' : i === at ? 'now' : '') + '"><i></i><b>' + x[0] + '</b></li>';
      }).join('') + '</ol>';
    }
    function sinceText(iso) {
      var t = new Date(iso).getTime(); if (isNaN(t)) return '';
      var m = Math.max(0, Math.floor((Date.now() - t) / 60000));
      return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
    }
    function untilText(iso) {
      var t = new Date(iso).getTime(); if (isNaN(t)) return '';
      var m = Math.round((t - Date.now()) / 60000);
      if (m <= 0) return 'Time to start';
      if (m < 60) return 'in ' + m + ' min';
      if (m < 1440) return 'in ' + Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
      return 'in ' + Math.floor(m / 1440) + ' days';
    }
    function drawRoom() {
      var box = view.querySelector('#lv-room'); if (!box) return;
      var live = sessions.filter(function (x) { return x.status === 'live'; })[0];
      var next = sessions.filter(function (x) { return x.status === 'scheduled' && x.startsAt; }).sort(function (a, b) { return a.startsAt.localeCompare(b.startsAt); })[0];
      var needRec = sessions.filter(function (x) { return x.status === 'ended' && !x.recordingRaw && !x.r2Uploaded; }).length;
      var enrolled = function (x) { return (courses.find(function (c) { return c.id === x.courseId; }) || {}).enrolledCount || 0; };
      var html = '';
      if (live) {
        html = '<article class="lv-room live" data-row data-id="' + esc(live.id) + '"><div class="lv-room-main"><p class="lv-room-k"><i></i>Live now</p><h2>' + esc(live.title) + '</h2>' +
          '<p class="muted">' + esc(live.courseTitle || '') + '</p></div>' +
          '<div class="lv-room-nums"><div><b data-since="' + esc(live.liveStartedAt || live.startedAt || live.startsAt) + '">' + esc(sinceText(live.liveStartedAt || live.startedAt || live.startsAt)) + '</b><span>on air</span></div>' +
          '<div><b>' + (live.attendees || 0) + (enrolled(live) ? '<small> / ' + enrolled(live) + '</small>' : '') + '</b><span>checked in</span></div></div>' +
          '<div class="lv-actions"><button class="lv-btn stop" type="button" data-set-status="ended">' + ICON.stop + 'End class</button><button class="lv-btn" type="button" data-chat-session="' + esc(live.id) + '">' + ICON.chat + 'Class chat</button></div></article>';
      } else if (next) {
        html = '<article class="lv-room next" data-row data-id="' + esc(next.id) + '"><div class="lv-room-main"><p class="lv-room-k">Next class</p><h2>' + esc(next.title) + '</h2>' +
          '<p class="muted">' + esc(next.courseTitle || '') + ' · ' + esc(new Date(next.startsAt).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })) + '</p></div>' +
          '<div class="lv-room-nums"><div><b data-until="' + esc(next.startsAt) + '">' + esc(untilText(next.startsAt)) + '</b><span>students see it locked until you go live</span></div></div>' +
          '<div class="lv-actions"><button class="lv-btn go" type="button" data-set-status="live">' + ICON.play + 'Go live</button></div></article>';
      }
      if (needRec) html += '<p class="lv-room-warn" role="status">' + needRec + (needRec === 1 ? ' ended class has' : ' ended classes have') + ' no recording yet. Students who missed the live class cannot finish that lesson until you add one.</p>';
      box.innerHTML = html;
    }
    setInterval(function () {
      if (!document.getElementById('lv-room')) return;
      document.querySelectorAll('#lv-room [data-since]').forEach(function (e) { e.textContent = sinceText(e.getAttribute('data-since')); });
      document.querySelectorAll('#lv-room [data-until]').forEach(function (e) { e.textContent = untilText(e.getAttribute('data-until')); });
    }, 30000);
    function card(s, i) {
      var d = s.startsAt ? new Date(s.startsAt) : null, valid = d && !isNaN(d);
      var lab = lessonLabel(s, lessonsByCourse), len = s.durationMinutes || 120;
      var pct = Math.min(100, Math.round(((s.attendees || 0) / Math.max(1, (courses.find(function (c) { return c.id === s.courseId; }) || {}).enrolledCount || 1)) * 100));
      var lessons = lessonsByCourse[s.courseId] || [];
      var action = s.status === 'live' ? '<button class="lv-btn stop" type="button" data-set-status="ended">' + ICON.stop + 'End class</button>'
        : s.status === 'scheduled' ? '<button class="lv-btn go" type="button" data-set-status="live">' + ICON.play + 'Go live</button>' : '';
      return '<article class="lv-card st-' + esc(s.status) + '" data-row data-id="' + esc(s.id) + '" style="--i:' + i + '">' +
        '<div class="lv-row"><div class="lv-date">' + (valid ? '<b>' + d.getDate() + '</b><span>' + d.toLocaleString('en-GB', { month: 'short' }) + '</span><small>' + d.toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '</small>' : '<b>–</b><span>TBA</span>') + '</div>' +
          '<div class="lv-info"><h3>' + esc(s.title) + '</h3><div class="lv-tags">' +
            '<span class="lv-tag status ' + esc(s.status) + '">' + (s.status === 'live' ? '<i></i>' : '') + (s.status === 'scheduled' ? 'Upcoming' : s.status === 'live' ? 'Live now' : 'Ended') + '</span>' +
            (dueNow(s) ? '<span class="lv-tag due">Time to start</span>' : '') +
            '<span class="lv-tag">' + ICON.book.replace('<svg', '<svg width="13" height="13"') + esc(s.courseTitle || '') + '</span>' +
            (lab ? '<span class="lv-tag">' + esc(lab) + '</span>' : '<span class="lv-tag">No lesson linked</span>') +
            '<span class="lv-tag">' + ICON.clock.replace('<svg', '<svg width="13" height="13"') + len + ' min</span>' +
            (s.recordingRaw ? '<span class="lv-tag">Recording added</span>' : '') +
            (s.status === 'ended' && !s.recordingRaw && !s.r2Uploaded ? '<span class="lv-tag due">Recording needed</span>' : '') + '</div>' + lifeRail(s) +
          '<div class="lv-meter"><div class="bar"><i data-w="' + pct + '"></i></div><span><b>' + (s.attendees || 0) + '</b> checked in</span></div></div>' +
          '<div class="lv-actions">' + action +
            '<button class="lv-btn" type="button" data-toggle="edit">' + ICON.edit + 'Edit</button>' +
            '<button class="lv-btn" type="button" data-chat-session="' + esc(s.id) + '">' + ICON.chat + 'Chat</button>' + '</div></div>' +
        '<div class="lv-drawer" data-drawer="edit"><div><div class="in">' +
          '<div class="lv-two"><div class="lv-f"><label>Title</label><input class="input" name="title" maxlength="120" value="' + esc(s.title) + '"></div>' +
            '<div class="lv-f"><label>Lesson</label><select class="input" name="lessonId">' + lessonOptions(lessons, s.lessonId) + '</select></div></div>' +
          '<div class="lv-two"><div class="lv-f"><label>Date and time</label><input class="input" type="datetime-local" name="startsAt" value="' + esc(toLocalInput(s.startsAt)) + '"></div>' +
            '<div class="lv-f"><label>Length (minutes)</label><input class="input" type="number" min="15" max="600" name="durationMinutes" value="' + len + '"></div></div>' +
          '<div class="lv-two"><div class="lv-f"><label>Status</label><select class="input" name="status">' + ['scheduled', 'live', 'ended'].map(function (x) { return '<option value="' + x + '"' + (s.status === x ? ' selected' : '') + '>' + (x === 'scheduled' ? 'Scheduled' : x === 'live' ? 'Live now' : 'Ended') + '</option>'; }).join('') + '</select></div>' +
            '<div class="lv-f"><label>Video room</label><input class="input" name="joinUrl" value="' + esc(s.joinUrl || '') + '" placeholder="Google Meet or Zoom link"></div></div>' +
          '<div class="lv-two"><div class="lv-f"><label>YouTube live link</label><input class="input" name="youtubeUrl" value="' + esc(s.watchUrl || '') + '" placeholder="https://www.youtube.com/watch?v=…"></div>' +
            '<div class="lv-f"><label>Recording link</label><input class="input" name="recordingUrl" value="' + esc(s.recordingRaw || '') + '" placeholder="YouTube link of the recording"></div></div>' +
          '<div class="lv-f" style="margin:12px 0"><label>Private Zoom recording (Cloudflare R2)</label><input type="file" accept="video/mp4,.mp4" data-r2-file><button class="btn btn-ghost btn-sm" type="button" data-r2-upload="' + esc(s.id) + '">Upload MP4 &amp; publish</button><small data-r2-progress>' + (s.r2Uploaded ? 'Private recording published' : 'Select a Zoom MP4 (up to 2 GB). Mark class Ended for playback.') + '</small></div>' +
          '<label class="lv-switch"><input type="checkbox" name="chatOpen"' + (s.chatOpen === false ? '' : ' checked') + '><span class="tr"></span>Class chat is open</label>' +
          '<div class="lv-actions" style="justify-content:flex-start"><button class="btn btn-solid btn-sm" type="button" data-save-session="' + esc(s.id) + '">Save changes</button>' +
            (isAdmin() ? '<button class="lv-btn danger" type="button" data-delete-session="' + esc(s.id) + '">' + ICON.trash + 'Delete</button>' : '') + '</div>' +
        '</div></div></div>' +
        '<div class="lv-drawer" data-drawer="chat"><div><div class="in"><div class="lv-chatlog" data-chat-log></div></div></div></div>' +
      '</article>';
    }
    function drawList(flash) {
      var q = query.toLowerCase();
      var rows = sessions.filter(function (s) {
        return (liveTab === 'all' || s.status === liveTab) && (!q || (s.title + ' ' + (s.courseTitle || '')).toLowerCase().indexOf(q) !== -1);
      });
      var order = { live: 0, scheduled: 1, ended: 2 };
      rows.sort(function (a, b) {
        if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
        return a.status === 'ended' ? (b.startsAt || '').localeCompare(a.startsAt || '') : (a.startsAt || '').localeCompare(b.startsAt || '');
      });
      var box = view.querySelector('#lv-list');
      box.innerHTML = rows.length ? '<div style="display:grid;gap:14px">' + rows.map(card).join('') + '</div>'
        : '<div class="lv-empty">' + ICON.empty + '<b>' + (sessions.length ? 'No classes match this view' : 'No classes yet') + '</b><span>' + (sessions.length ? 'Try another tab or clear the search.' : 'Schedule your first live class using the form.') + '</span></div>';
      requestAnimationFrame(function () { requestAnimationFrame(function () { box.querySelectorAll('[data-w]').forEach(function (el) { el.style.width = el.getAttribute('data-w') + '%'; }); }); });
      if (flash) { var el = box.querySelector('[data-id="' + flash + '"]'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      bindCards();
    }
    function draw(flash) { drawStats(false); drawTabs(); drawRoom(); drawList(flash); }

    async function patch(id, body, okMsg) {
      var r = await api('/api/staff/sessions/' + encodeURIComponent(id), { method: 'PATCH', body: body });
      var i = sessions.findIndex(function (x) { return x.id === id; });
      if (i >= 0) { var keep = sessions[i].courseTitle; sessions[i] = Object.assign({}, sessions[i], r.session, { courseTitle: keep, recordingRaw: body.recordingUrl !== undefined ? body.recordingUrl : sessions[i].recordingRaw }); }
      toast(okMsg); draw();
    }
    function bindCards() {
      view.querySelectorAll('[data-toggle=edit]').forEach(function (b) {
        b.addEventListener('click', function () { b.closest('[data-row]').querySelector('[data-drawer=edit]').classList.toggle('open'); });
      });
      view.querySelectorAll('[data-set-status]').forEach(function (b) {
        b.addEventListener('click', async function () {
          b.disabled = true;
          try { await patch(b.closest('[data-row]').getAttribute('data-id'), { status: b.getAttribute('data-set-status') }, b.getAttribute('data-set-status') === 'live' ? 'You are live. Students were notified.' : 'Class ended.'); }
          catch (e) { toast(e.message, 'err'); b.disabled = false; }
        });
      });
      view.querySelectorAll('[data-r2-upload]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var row = btn.closest('[data-row]'), file = row.querySelector('[data-r2-file]').files[0], msg = row.querySelector('[data-r2-progress]');
          if (!file || !/\.mp4$/i.test(file.name)) return toast('Choose a Zoom MP4 recording.', 'err');
          if (file.size > 2 * 1024 ** 3) return toast('Video must be smaller than 2 GB.', 'err');
          btn.disabled = true;
          try {
            msg.textContent = 'Preparing private upload…';
            var id = btn.getAttribute('data-r2-upload');
            var ticket = await api('/api/staff/sessions/' + encodeURIComponent(id) + '/r2-upload', { method: 'POST', body: { filename: file.name, size: file.size }, timeout: 45000 });
            msg.textContent = 'Uploading to Cloudflare R2… Keep this page open.';
            var upload;
            try { upload = await fetch(ticket.url, { method: 'PUT', headers: { 'Content-Type': ticket.contentType }, body: file }); }
            catch (err) {
              var reason = 'The browser could not connect to the private Cloudflare upload endpoint.';
              try {
                var diag = await api('/api/staff/r2-diagnostics', { timeout: 12000 });
                if (!diag.configured || !diag.serverReachable) reason = 'Vercel to Cloudflare R2 check failed: ' + (diag.issue || 'Unknown issue');
                else reason = 'Vercel can reach R2, but your browser cannot send the file. This points to browser/network filtering or a presigned-request restriction.';
              } catch (diagnosticError) {
                reason = 'Upload failed and the R2 diagnostic could not complete: ' + (diagnosticError.message || 'connection error');
              }
              throw new Error(reason);
            }
            if (!upload.ok) throw new Error('R2 upload failed (' + upload.status + '). Check bucket CORS settings.');
            msg.textContent = 'Verifying uploaded file…';
            await api('/api/staff/sessions/' + encodeURIComponent(id) + '/r2-publish', { method: 'POST', body: { key: ticket.key }, timeout: 45000 });
            msg.textContent = 'Recording published. Students can watch after the class ends.';
            toast('Private recording published successfully.');
          } catch (e) { msg.textContent = e.message; toast(e.message, 'err'); }
          btn.disabled = false;
        });
      });
      view.querySelectorAll('[data-save-session]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var row = btn.closest('[data-row]'), q = function (n) { return row.querySelector('[name=' + n + ']'); };
          btn.disabled = true;
          try {
            await patch(btn.getAttribute('data-save-session'), { title: q('title').value.trim(), lessonId: q('lessonId').value, startsAt: q('startsAt').value, status: q('status').value,
              youtubeUrl: q('youtubeUrl').value.trim(), joinUrl: q('joinUrl').value.trim(), durationMinutes: q('durationMinutes').value,
              recordingUrl: q('recordingUrl').value.trim(), chatOpen: q('chatOpen').checked }, 'Class updated.');
          } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
        });
      });
      view.querySelectorAll('[data-delete-session]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          if (!window.confirm('Delete this class and its chat history?')) return;
          var id = btn.getAttribute('data-delete-session'), row = btn.closest('[data-row]');
          try {
            await api('/api/staff/sessions/' + encodeURIComponent(id), { method: 'DELETE' });
            row.classList.add('lv-leave');
            setTimeout(function () { sessions = sessions.filter(function (x) { return x.id !== id; }); toast('Class deleted.'); draw(); }, 330);
          } catch (e) { toast(e.message, 'err'); }
        });
      });
      view.querySelectorAll('[data-chat-session]').forEach(function (btn) {
        btn.addEventListener('click', function () { openChatModeration(btn.getAttribute('data-chat-session'), btn); });
      });
    }
    view.querySelector('#lv-search').addEventListener('input', function (e) { query = e.target.value; drawList(); });

    drawStats(true); drawTabs(); drawRoom(); drawList();
    window.addEventListener('resize', drawTabs, { once: true });
  }

  async function openChatModeration(sessionId, btn) {
    var box = btn.closest('[data-row]');
    var drawer = box.querySelector('[data-drawer=chat]');
    var log = drawer.querySelector('[data-chat-log]');
    if (drawer.classList.contains('open')) { drawer.classList.remove('open'); return; }
    log.innerHTML = '<p class="muted">Loading chat…</p>';
    drawer.classList.add('open');
    try {
      var r = await api('/api/staff/sessions/' + encodeURIComponent(sessionId) + '/chat');
      log.innerHTML = r.messages.length ? r.messages.map(function (m) {
        return '<div class="lv-msg"><div><b>' + esc(m.name) + '</b><span>' + esc(m.role) + ' · ' + esc(fmt(m.createdAt)) + '</span><p>' + esc(m.text) + '</p></div>' +
          '<button class="lv-btn danger" type="button" data-del-msg="' + esc(m.id) + '">Remove</button></div>';
      }).join('') : '<p class="muted">No messages yet.</p>';
      log.querySelectorAll('[data-del-msg]').forEach(function (b) {
        b.addEventListener('click', async function () {
          try { await api('/api/staff/chat/' + encodeURIComponent(b.getAttribute('data-del-msg')), { method: 'DELETE' }); b.closest('.lv-msg').remove(); toast('Message removed.'); }
          catch (e) { toast(e.message, 'err'); }
        });
      });
    } catch (e) { log.innerHTML = '<p class="muted">' + esc(e.message) + '</p>'; }
  }

  /* ---------- Assignments and marking ---------- */
  async function renderAssignments() {
    crumb.textContent = 'Assignments';
    // Fetch compact assignment metadata in a single authenticated request.
    var payload = await api('/api/staff/teaching-overview');
    var courses = payload.courses || [];
    var rows = payload.assignments || [];
    var lessonsByCourse = payload.lessonsByCourse || {};
    setView(head('Teaching', 'Assignments', 'Set work, read submissions, and give marks and feedback.') +
      '<section class="box"><h2>New assignment</h2>' +
      '<form class="form-grid" id="assign-form">' +
        '<div class="grid-2"><div class="field"><label>Course</label><select class="input" name="courseId" required>' + courseOptions(courses, courses[0] ? courses[0].id : '') + '</select></div>' +
        '<div class="field"><label>Lesson</label><select class="input" name="lessonId">' + lessonOptions(lessonsByCourse[courses[0] ? courses[0].id : ''] || [], '') + '</select><span class="hint">Students must submit this to finish the lesson and unlock the next one.</span></div></div>' +
        '<div class="field"><label>Title</label><input class="input" name="title" required maxlength="120"></div>' +
        '<div class="field"><label>Instructions</label><textarea class="input" name="instructions" maxlength="5000" placeholder="What should students do?"></textarea></div>' +
        '<div class="grid-2"><div class="field"><label>Due date</label><input class="input" type="date" name="dueAt"></div>' +
        '<div class="field"><label>Maximum marks</label><input class="input" type="number" name="maxMarks" min="1" max="1000" value="100"></div></div>' +
        '<div><button class="btn btn-solid" type="submit">Create assignment</button></div>' +
      '</form></section>' +
      '<section class="box"><h2>Assignments</h2>' + (rows.length ? rows.map(function (a) {
        return '<div class="sub-row" style="grid-template-columns:2fr 1fr auto"><div><b>' + esc(a.title) + '</b><p class="muted" style="font-size:.85rem">' + esc(a.courseTitle) + esc(a.lessonLabel || '') + ' · due ' + esc(a.dueAt || 'no date') + ' · ' + a.maxMarks + ' marks</p></div>' +
          '<div></div><div class="row-actions"><button class="btn btn-solid btn-sm" type="button" data-grade="' + esc(a.id) + '">Submissions</button>' +
          (isAdmin() ? '<button class="btn btn-ghost btn-sm" type="button" data-del-assign="' + esc(a.id) + '">Delete</button>' : '') + '</div></div>';
      }).join('') : '<p class="muted">No assignments yet.</p>') + '</section>' +
      '<section class="box" id="grading" hidden></section>');

    bindForm('#assign-form', async function (f) {
      await api('/api/staff/assignments', { method: 'POST', body: { courseId: fv(f, 'courseId'), lessonId: fv(f, 'lessonId'), title: fv(f, 'title'), instructions: fv(f, 'instructions'), dueAt: fv(f, 'dueAt'), maxMarks: Number(fv(f, 'maxMarks')) || 100 } });
      toast('Assignment created.');
      renderAssignments();
    });
    var af = view.querySelector('#assign-form');
    if (af) af.elements.courseId.addEventListener('change', function () { af.elements.lessonId.innerHTML = lessonOptions(lessonsByCourse[af.elements.courseId.value] || [], ''); });
    view.querySelectorAll('[data-grade]').forEach(function (b) {
      b.addEventListener('click', function () { loadSubmissions(b.getAttribute('data-grade')); });
    });
    view.querySelectorAll('[data-del-assign]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this assignment and all its submissions?')) return;
        try { await api('/api/staff/assignments/' + encodeURIComponent(b.getAttribute('data-del-assign')), { method: 'DELETE' }); toast('Deleted.'); renderAssignments(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Marking (table: marks and feedback side by side) ---------- */
  function gradeFor(marks, max) {
    if (marks === '' || marks == null || !max) return null;
    var pct = Number(marks) / max * 100;
    if (pct >= 75) return { key: 'distinction', label: 'Distinction' };
    if (pct >= 50) return { key: 'pass', label: 'Pass' };
    return { key: 'fail', label: 'Fail' };
  }
  function pillHtml(g) { return g ? '<span class="gpill ' + g.key + '">' + g.label + '</span>' : '<span class="gpill none">Not marked</span>'; }
  async function loadSubmissions(assignmentId) {
    var box = document.getElementById('grading');
    box.hidden = false;
    box.innerHTML = '<p class="muted">Loading submissions…</p>';
    try {
      var r = await api('/api/staff/assignments/' + encodeURIComponent(assignmentId) + '/submissions');
      var max = r.assignment.maxMarks;
      box.innerHTML = '<div class="mk-head"><div><p class="eyebrow">Marking</p><h3>' + esc(r.assignment.title) + '</h3></div><span class="muted">Out of ' + max + ' · ' + r.submissions.length + ' submission' + (r.submissions.length === 1 ? '' : 's') + '</span></div>' +
        (r.submissions.length ? '<div class="dt-wrap"><table class="dt mk"><thead><tr><th>Student</th><th>Submitted work</th><th>Marks</th><th>Feedback</th><th>Result</th><th></th></tr></thead><tbody>' +
          r.submissions.map(function (s, i) {
            var work = s.text ? '<p class="mk-work">' + esc(s.text.length > 220 ? s.text.slice(0, 220) + '…' : s.text) + '</p>' : '<p class="muted">No written answer.</p>';
            var link = s.link ? '<a class="mk-link" href="' + esc(s.link) + '" target="_blank" rel="noopener">Open link ↗</a>' : '';
            return '<tr style="--i:' + i + '" data-sub="' + esc(s.id) + '">' +
              '<td><div class="mk-who"><b>' + esc(s.studentName) + '</b><span class="muted small">' + esc(s.studentEmail) + '</span><span class="muted small">Submitted ' + esc(fmt(s.submittedAt)) + '</span></div></td>' +
              '<td class="mk-wcell">' + work + link + '</td>' +
              '<td><input class="input mk-in" type="number" min="0" max="' + max + '" name="marks" value="' + (s.marks == null ? '' : s.marks) + '" aria-label="Marks out of ' + max + '"></td>' +
              '<td><textarea class="input mk-fb" name="feedback" rows="3" maxlength="2000" aria-label="Feedback">' + esc(s.feedback) + '</textarea></td>' +
              '<td><span class="mk-pill" data-pill>' + pillHtml(s.grade) + '</span></td>' +
              '<td class="dt-act"><label class="small mk-resub"><input type="checkbox" data-resub> Ask to resubmit</label> <button class="btn btn-solid btn-sm" type="button" data-save-grade="' + esc(s.id) + '">Save</button></td></tr>';
          }).join('') + '</tbody></table></div>' : '<p class="muted">No submissions yet.</p>');
      box.querySelectorAll('tr[data-sub]').forEach(function (row) {
        var input = row.querySelector('[name=marks]');
        input.addEventListener('input', function () {
          row.querySelector('[data-pill]').innerHTML = pillHtml(gradeFor(input.value, max));
        });
      });
      box.querySelectorAll('[data-save-grade]').forEach(function (b) {
        b.addEventListener('click', async function () {
          var row = b.closest('tr');
          b.disabled = true;
          try {
            await api('/api/staff/submissions/' + encodeURIComponent(b.getAttribute('data-save-grade')) + '/grade', { method: 'POST', body: {
              marks: row.querySelector('[name=marks]').value, feedback: row.querySelector('[name=feedback]').value.trim(), requestResubmit: !!row.querySelector('[data-resub]').checked
            } });
            toast('Marks saved. The student has been notified.');
            row.classList.add('mk-saved');
            setTimeout(function () { row.classList.remove('mk-saved'); }, 1400);
          } catch (e) { toast(e.message, 'err'); }
          finally { b.disabled = false; }
        });
      });
    } catch (e) { box.innerHTML = '<p class="muted">' + esc(e.message) + '</p>'; }
  }

  /* ---------- Courses and lessons (admin) ---------- */
  /* Course images: resized in the browser to a light JPEG */
  function readImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file) return reject(new Error('Choose an image first.'));
      var img = new Image();
      img.onload = function () {
        var max = 900, scale = Math.min(1, max / Math.max(img.width, img.height));
        var w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        var canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.onerror = function () { reject(new Error('That file could not be read as an image.')); };
      var reader = new FileReader();
      reader.onload = function () { img.src = reader.result; };
      reader.readAsDataURL(file);
    });
  }

  // "Coming soon" switch and the discount ("save X, Y% off") fields, shared by the new-course and edit forms
  function statusSelect(soon) {
    return '<select class="input" name="comingSoon"><option value="false"' + (soon ? '' : ' selected') + '>Open for enrolment</option>' +
      '<option value="true"' + (soon ? ' selected' : '') + '>Coming soon (students join the waiting list)</option></select>';
  }
  function offerFields(orig, ends) {
    return '<div class="offer-fields"><div class="offer-fields-h"><b>Discount offer</b><span>Enter a genuine former price to display a verified discount. The 50% calculation is a suggestion only, not proof of a former price.</span></div>' +
      '<div class="grid-3"><div class="field"><label>Normal price (NGN, crossed out)</label><input class="input" type="number" name="originalPrice" min="0" value="' + (orig || '') + '" placeholder="e.g. 80000" data-offer-orig><button type="button" class="btn btn-ghost btn-sm" data-suggest-orig>Calculate +50% suggestion</button><small>Only save this as a former price if it was genuinely offered at that amount.</small></div>' +
      '<div class="field"><label>Offer ends on (optional)</label><input class="input" type="date" name="offerEnds" value="' + esc(ends || '') + '"></div>' +
      '<div class="field"><label>Preview</label><div class="offer-preview" data-offer-prev>Set a normal price above the selling price.</div></div></div></div>';
  }
  function bindOfferPreview(form) {
    var p = form.querySelector('[data-offer-prev]'); if (!p) return;
    function upd() {
      var price = Number(form.elements.price.value) || 0, o = Number(form.elements.originalPrice.value) || 0;
      if (o > price && price > 0) p.innerHTML = '<s>' + naira(o) + '</s> <b>' + naira(price) + '</b> <em>Save ' + naira(o - price) + ' · ' + Math.round((o - price) / o * 100) + '% OFF</em>';
      else p.textContent = o ? 'The normal price must be higher than the selling price.' : 'Set a normal price above the selling price.';
    }
    var suggest = form.querySelector('[data-suggest-orig]');
    if (suggest) suggest.addEventListener('click', function () {
      var current = Number(form.elements.price.value) || 0;
      if (current <= 0) { p.textContent = 'Enter a positive selling price first.'; return; }
      form.elements.originalPrice.value = Math.round(current * 1.5);
      upd();
      p.insertAdjacentHTML('beforeend', '<small style="display:block;width:100%">Suggested comparison only. Confirm this was a genuine previous selling price before saving.</small>');
    });
    form.elements.price.addEventListener('input', upd); form.elements.originalPrice.addEventListener('input', upd); upd();
  }

  async function renderCourses(arg) {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Courses & lessons';
    if (arg) return renderCourseEditor(arg);
    var courses = await allCourses();
    setView(head('Catalogue', 'Courses & lessons', 'Create courses, set prices, and write the lessons students see.') +
      '<section class="box"><h2>New course</h2><form class="form-grid" id="course-form">' +
        '<div class="grid-2"><div class="field"><label>Title</label><input class="input" name="title" required maxlength="120"></div>' +
        '<div class="field"><label>Subtitle</label><input class="input" name="subtitle" maxlength="80" placeholder="e.g. Full course · Pay once or in installments"></div></div>' +
        '<div class="field"><label>Summary</label><textarea class="input" name="summary" maxlength="500"></textarea></div>' +
        '<div class="grid-3"><div class="field"><label>Level</label><input class="input" name="level" value="Beginner" maxlength="30"></div>' +
        '<div class="field"><label>Price (' + 'NGN' + ', 0 = free)</label><input class="input" type="number" name="price" min="0" value="0"></div>' +
        '<div class="field"><label>Course status</label>' + statusSelect(false) + '</div></div>' +
        offerFields(0, null) +
        '<div class="field"><label>Course image</label><div class="img-up"><div class="img-prev" id="new-prev"><span>No image yet</span></div>' +
        '<div class="img-up-side"><input type="file" name="image" id="new-file" accept="image/jpeg,image/png,image/webp" class="input">' +
        '<p class="muted" style="font-size:.85rem;margin:8px 0 0">JPG, PNG or WebP, under 200 KB. Shown on the course card.</p></div></div></div>' +
        '<div><button class="btn btn-solid" type="submit">Create course</button></div></form></section>' +
      '<section class="box"><h2>All courses</h2><div class="table-wrap"><table class="tbl"><thead><tr><th>Course</th><th>Price</th><th>Lessons</th><th></th></tr></thead><tbody>' +
        courses.map(function (c) {
          return '<tr><td><b>' + esc(c.title) + '</b><div class="muted" style="font-size:.85rem">' + esc(c.subtitle || '') + '</div></td><td>' + (c.free ? 'Free' : naira(c.price)) + '</td><td>' + c.lessons.length + '</td>' +
            '<td><a class="btn btn-ghost btn-sm" href="#courses/' + esc(c.id) + '">Manage</a></td></tr>';
        }).join('') + '</tbody></table></div></section>');
    var nf = document.getElementById('new-file');
    if (nf) nf.addEventListener('change', function () {
      var file = nf.files && nf.files[0]; if (!file) return;
      readImage(file).then(function (url) { document.getElementById('new-prev').innerHTML = '<img src="' + url + '" alt="">'; })
        .catch(function (e) { toast(e.message, 'err'); });
    });
    bindOfferPreview(document.getElementById('course-form'));
    bindForm('#course-form', async function (f) {
      var r = await api('/api/staff/courses', { method: 'POST', body: { title: fv(f, 'title'), subtitle: fv(f, 'subtitle'), summary: fv(f, 'summary'), level: fv(f, 'level'), price: Number(fv(f, 'price')) || 0,
        comingSoon: fv(f, 'comingSoon') === 'true', originalPrice: Number(fv(f, 'originalPrice')) || 0, offerEnds: fv(f, 'offerEnds') } });
      var file = f.querySelector('input[type=file]').files[0];
      if (file) {
        try { await api('/api/staff/courses/' + encodeURIComponent(r.course.id) + '/image', { method: 'POST', body: { data: await readImage(file) } }); }
        catch (e) { toast('Course created, but the image could not be saved: ' + e.message, 'err'); }
      }
      toast('Course created. Now add its lessons.');
      location.hash = '#courses/' + r.course.id;
    });
  }

  async function renderCourseEditor(id) {
    var c = (await api('/api/staff/courses/' + encodeURIComponent(id))).course;
    var CATS = (await api('/api/course-categories')).categories;
    var opt = function (v, label, cur) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; };
    var num = function (v) { return v == null ? '' : v; };
    setView(head('Course', c.title, c.subtitle || '') +
      '<div class="row-actions" style="margin-bottom:18px"><a class="btn btn-ghost btn-sm" href="#courses">← All courses</a></div>' +
      '<section class="box"><h2>Course image</h2><div class="img-up img-up-lg">' +
        '<div class="img-prev" id="ed-prev">' + (c.hasImage ? '<img src="/api/courses/' + encodeURIComponent(c.id) + '/image?v=' + Date.now() + '" alt="Current course image">' : '<span>No image yet</span>') + '</div>' +
        '<div class="img-up-side"><p class="muted" style="margin:0 0 12px">Shown on the course card in the student dashboard and on the academy page. You can replace it or remove it at any time.</p>' +
        '<div class="row-actions"><label class="btn btn-ghost btn-sm img-pick">' + (c.hasImage ? 'Replace image' : 'Upload image') + '<input type="file" id="ed-file" accept="image/jpeg,image/png,image/webp" hidden></label>' +
        (c.hasImage ? '<button class="btn btn-ghost btn-sm" type="button" id="ed-remove">Remove image</button>' : '') + '</div></div></div></section>' +
      '<section class="box"><h2>Course details</h2><form class="form-grid" id="edit-course">' +
        '<div class="grid-2"><div class="field"><label>Title</label><input class="input" name="title" value="' + esc(c.title) + '" maxlength="120"></div>' +
        '<div class="field"><label>Subtitle</label><input class="input" name="subtitle" value="' + esc(c.subtitle || '') + '" maxlength="80"></div></div>' +
        '<div class="field"><label>Summary</label><textarea class="input" name="summary" maxlength="500">' + esc(c.summary || '') + '</textarea></div>' +
        '<div class="grid-3"><div class="field"><label>Level</label><input class="input" name="level" value="' + esc(c.level || '') + '"></div>' +
        '<div class="field"><label>Price (NGN, 0 = free)</label><input class="input" type="number" name="price" min="0" value="' + c.price + '"></div>' +
        '<div class="field"><label>Course status</label>' + statusSelect(c.comingSoon) + '</div></div>' +
        (c.comingSoon ? '<div class="soon-banner"><div><b>' + (c.waitlistCount || 0) + '</b> ' + ((c.waitlistCount || 0) === 1 ? 'person is' : 'people are') + ' on the waiting list for this course.' +
          (c.minStudents ? ' Minimum to run: <b>' + c.minStudents + '</b>.' : '') + '</div>' +
          '<div class="row-actions"><a class="btn btn-ghost btn-sm" href="#waitlist">See who is waiting</a><button class="btn btn-solid btn-sm" type="button" id="launch-course">Launch course now</button></div></div>' : '') +
        '<div class="field"><label>Payment options for this course</label><div class="row-actions"><label class="muted"><input type="checkbox" name="inst2"' + ((c.installmentPlans || [2, 3]).indexOf(2) >= 0 ? ' checked' : '') + '> Allow 2 installments</label>' +
          '<label class="muted"><input type="checkbox" name="inst3"' + ((c.installmentPlans || [2, 3]).indexOf(3) >= 0 ? ' checked' : '') + '> Allow 3 installments</label></div>' +
          '<p class="muted small" style="margin:6px 0 0">Students can always pay in full. Installments are only shown above the minimum price in Business rules, and only while there is enough time before the course ends.</p></div>' +
        offerFields(c.originalPrice, c.offerEnds) +
        '<div class="grid-2"><div class="field"><label>Category</label><select class="input" name="category"><option value="">Not set</option>' + CATS.map(function (x) { return opt(x.id, x.label + (x.comingSoon ? ' (coming soon)' : ''), c.category); }).join('') + '</select></div>' +
        '<div class="field"><label>Instructor</label><input class="input" name="instructor" maxlength="120" value="' + esc(c.instructor || '') + '" placeholder="Name of the qualified instructor"></div></div>' +
        '<div class="grid-3"><div class="field"><label>Start date</label><input class="input" type="date" name="startDate" value="' + esc(c.startDate || '') + '"></div>' +
        '<div class="field"><label>Duration</label><input class="input" name="duration" maxlength="60" value="' + esc(c.duration || '') + '" placeholder="e.g. 2 weeks"></div>' +
        '<div class="field"><label>Class days and times</label><input class="input" name="schedule" maxlength="240" value="' + esc(c.schedule || '') + '" placeholder="e.g. Mon, Wed, Fri · 7:00 pm"></div></div>' +
        '<div class="grid-3"><div class="field"><label>Classes per week</label><input class="input" type="number" name="classesPerWeek" min="1" max="7" value="' + num(c.classesPerWeek) + '"></div>' +
        '<div class="field"><label>Live sessions in total</label><input class="input" type="number" name="sessionsTotal" min="1" max="60" value="' + num(c.sessionsTotal) + '"></div>' +
        '<div class="field"><label>Minimum students to run the course</label><input class="input" type="number" name="minStudents" min="1" value="' + num(c.minStudents) + '" placeholder="Not set"></div></div>' +
        '<div class="row-actions"><button class="btn btn-solid" type="submit">Save details</button>' +
        '<button class="btn btn-ghost" type="button" id="delete-course">Delete course</button></div></form></section>' +
      '<section class="box"><h2>Lessons</h2>' +
        (c.lessons.length ? c.lessons.map(function (l, i) {
          return '<div class="lesson-row"><span class="n">' + String(i + 1).padStart(2, '0') + '</span><div><b>' + esc(l.title) + '</b><small> · ' + (l.free ? 'Free preview' : 'Paid') + '</small></div>' +
            '<div class="row-actions"><button class="btn btn-ghost btn-sm" type="button" data-edit-lesson="' + esc(l.id) + '">Edit</button>' +
            '<button class="btn btn-ghost btn-sm" type="button" data-del-lesson="' + esc(l.id) + '">Delete</button></div></div>';
        }).join('') : '<p class="muted">No lessons yet. Add the first one below.</p>') +
      '</section>' +
      '<section class="box" id="lesson-box"><h2 id="lesson-h">Add a lesson</h2><form class="form-grid" id="lesson-form">' +
        '<input type="hidden" name="lessonId">' +
        '<div class="field"><label>Title</label><input class="input" name="title" required maxlength="120"></div>' +
        '<div class="field"><label>Lesson content (leave a blank line between paragraphs)</label><textarea class="input" name="body" rows="8" maxlength="20000"></textarea></div>' +
        '<div class="field"><label>Minutes to finish (optional)</label><input class="input" type="number" min="1" max="600" name="minutes"></div>' +
        '<div class="field" style="grid-column:1/-1"><label>Resources, one per line: Title | https://link</label><textarea class="input" name="resources" rows="3" maxlength="4000" placeholder="Prompt sheet | https://drive.google.com/..."></textarea></div>' +
        '<label class="check"><input type="checkbox" name="free"> Free preview (students can open it without paying)</label>' +
        '<div class="row-actions"><button class="btn btn-solid" type="submit" id="lesson-submit">Add lesson</button><button class="btn btn-ghost" type="button" id="lesson-cancel" hidden>Cancel edit</button></div>' +
      '</form></section>');

    var lessons = {};
    c.lessons.forEach(function (l) { lessons[l.id] = l; });
    var ef = document.getElementById('ed-file');
    if (ef) ef.addEventListener('change', async function () {
      try {
        var url = await readImage(ef.files[0]);
        await api('/api/staff/courses/' + encodeURIComponent(id) + '/image', { method: 'POST', body: { data: url } });
        toast('Course image saved. Students will see it straight away.');
        renderCourseEditor(id);
      } catch (e) { toast(e.message, 'err'); }
    });
    var er = document.getElementById('ed-remove');
    if (er) er.addEventListener('click', async function () {
      if (!window.confirm('Remove this course image?')) return;
      try {
        await api('/api/staff/courses/' + encodeURIComponent(id) + '/image', { method: 'DELETE' });
        toast('Course image removed.');
        renderCourseEditor(id);
      } catch (e) { toast(e.message, 'err'); }
    });
    bindForm('#edit-course', async function (f) {
      var det = { title: fv(f, 'title'), subtitle: fv(f, 'subtitle'), summary: fv(f, 'summary'), level: fv(f, 'level'), price: Number(fv(f, 'price')) || 0,
        category: fv(f, 'category'), instructor: fv(f, 'instructor'), startDate: fv(f, 'startDate'), duration: fv(f, 'duration'), schedule: fv(f, 'schedule'),
        classesPerWeek: fv(f, 'classesPerWeek'), sessionsTotal: fv(f, 'sessionsTotal'), minStudents: fv(f, 'minStudents'),
        comingSoon: fv(f, 'comingSoon') === 'true', originalPrice: Number(fv(f, 'originalPrice')) || 0, offerEnds: fv(f, 'offerEnds'),
        installmentPlans: [f.elements.inst2.checked ? 2 : 0, f.elements.inst3.checked ? 3 : 0].filter(Boolean) };
      try { await api('/api/staff/courses/' + encodeURIComponent(id), { method: 'PATCH', body: det }); }
      catch (e) { toast(e.message, 'err'); return; }
      toast('Course saved.');
      renderCourseEditor(id);
    });
    bindOfferPreview(document.getElementById('edit-course'));
    var lc = document.getElementById('launch-course');
    if (lc) lc.addEventListener('click', async function () {
      if (!window.confirm('Launch this course now? Students can enrol straight away and everyone on the waiting list is notified.')) return;
      try { var r = await api('/api/staff/courses/' + encodeURIComponent(id) + '/launch', { method: 'POST', body: {} }); toast('Course launched. ' + r.notified + ' waiting-list ' + (r.notified === 1 ? 'person was' : 'people were') + ' notified.'); renderCourseEditor(id); }
      catch (e) { toast(e.message, 'err'); }
    });
    document.getElementById('delete-course').addEventListener('click', async function () {
      if (!window.confirm('Delete this course? This cannot be undone.')) return;
      try { await api('/api/staff/courses/' + encodeURIComponent(id), { method: 'DELETE' }); toast('Course deleted.'); location.hash = '#courses'; }
      catch (e) { toast(e.message, 'err'); }
    });

    var lf = document.getElementById('lesson-form');
    function resetLessonForm() {
      lf.reset(); lf.elements.lessonId.value = '';
      document.getElementById('lesson-h').textContent = 'Add a lesson';
      document.getElementById('lesson-submit').textContent = 'Add lesson';
      document.getElementById('lesson-cancel').hidden = true;
    }
    document.getElementById('lesson-cancel').addEventListener('click', resetLessonForm);
    view.querySelectorAll('[data-edit-lesson]').forEach(function (b) {
      b.addEventListener('click', function () {
        var l = lessons[b.getAttribute('data-edit-lesson')];
        lf.elements.lessonId.value = l.id; lf.elements.title.value = l.title; lf.elements.body.value = l.body; lf.elements.free.checked = !!l.free;
        lf.elements.minutes.value = l.minutes || ''; lf.elements.resources.value = l.resources || '';
        document.getElementById('lesson-h').textContent = 'Edit lesson';
        document.getElementById('lesson-submit').textContent = 'Save lesson';
        document.getElementById('lesson-cancel').hidden = false;
        document.getElementById('lesson-box').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    view.querySelectorAll('[data-del-lesson]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this lesson?')) return;
        try { await api('/api/staff/lessons/' + encodeURIComponent(b.getAttribute('data-del-lesson')), { method: 'DELETE' }); toast('Lesson deleted.'); renderCourseEditor(id); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
    bindForm('#lesson-form', async function (f) {
      var lid = fv(f, 'lessonId');
      var body = { title: fv(f, 'title'), body: f.elements.body.value, free: f.elements.free.checked, minutes: fv(f, 'minutes'), resources: f.elements.resources.value };
      if (lid) await api('/api/staff/lessons/' + encodeURIComponent(lid), { method: 'PATCH', body: body });
      else await api('/api/staff/courses/' + encodeURIComponent(id) + '/lessons', { method: 'POST', body: body });
      toast(lid ? 'Lesson saved.' : 'Lesson added.');
      renderCourseEditor(id);
    });
  }

  /* ---------- Users and roles (admin) ---------- */
  /* WhatsApp chat link with a friendly opening message the admin can edit before sending */
  function waLink(u, text) {
    var n = String(u.whatsapp || '').replace(/\D/g, '');
    if (!n) return '';
    var first = String(u.name || '').trim().split(/\s+/)[0] || 'there';
    var msg = text || ('Hello ' + first + ', this is DEBONE Academy. We saw you created an account with us. Is there anything we can help you with, or any question about our courses?');
    return 'https://wa.me/' + n + '?text=' + encodeURIComponent(msg);
  }
  var userFilter = 'all';
  async function renderUsers() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Users & roles';
    var r = await api('/api/staff/users');
    var shown = r.users.filter(function (u) {
      if (userFilter === 'idle') return (u.role || 'student') === 'student' && !u.paid && !u.enrolled;
      if (userFilter === 'late') return u.plansLate;
      return true;
    });
    var idle = r.users.filter(function (u) { return (u.role || 'student') === 'student' && !u.paid && !u.enrolled; }).length;
    var chip = function (k, label) { return '<button type="button" class="btn ' + (userFilter === k ? 'btn-solid' : 'btn-ghost') + ' btn-sm" data-ufilter="' + k + '">' + label + '</button>'; };
    setView(head('People', 'Users & roles', 'Make instructors, promote admins, see who is enrolled, and message students on WhatsApp.') +
      '<div class="row-actions" style="margin-bottom:14px">' + chip('all', 'Everyone (' + r.users.length + ')') + chip('idle', 'Signed up, no course yet (' + idle + ')') + chip('late', 'Late installment') + '</div>' +
      '<section class="box"><div class="table-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Email</th><th>WhatsApp</th><th>Joined</th><th>Enrolled</th><th>Role</th><th></th></tr></thead><tbody>' +
      (shown.length ? shown.map(function (u) {
        var link = waLink(u);
        return '<tr><td><b>' + esc(u.name) + '</b>' + ((u.role || 'student') === 'student' && !u.paid && !u.enrolled ? '<div class="muted" style="font-size:.8rem">No course yet</div>' : '') + '</td><td>' + esc(u.email) + '</td>' +
          '<td>' + (link ? '<a class="btn btn-ghost btn-sm" href="' + esc(link) + '" target="_blank" rel="noopener">Message ' + esc(u.whatsapp) + '</a>' : '<span class="muted">Not given</span>') + '</td>' +
          '<td>' + esc(fmt(u.createdAt)) + '</td><td>' + u.enrolled + '</td>' +
          '<td><select class="input role-select" data-user="' + esc(u.id) + '" style="min-width:150px">' +
          ['student', 'instructor', 'admin'].map(function (x) { return '<option value="' + x + '"' + (u.role === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') +
          '</select></td><td>' + ((u.role || 'student') === 'student' ? '<a class="btn btn-ghost btn-sm" href="#enrol/' + encodeURIComponent(u.id) + '">Enrol</a>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="7" class="muted">Nobody here.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-ufilter]').forEach(function (b) { b.addEventListener('click', function () { userFilter = b.getAttribute('data-ufilter'); renderUsers(); }); });
    view.querySelectorAll('.role-select').forEach(function (s) {
      s.addEventListener('change', async function () {
        try { await api('/api/staff/users/' + encodeURIComponent(s.getAttribute('data-user')), { method: 'PATCH', body: { role: s.value } }); toast('Role updated.'); }
        catch (e) { toast(e.message, 'err'); renderUsers(); }
      });
    });
  }

  /* ---------- Manual enrolment (admin): for students who paid privately ---------- */
  var enrolState = null;
  async function renderEnrol(userId) {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Enrol a student';
    var res = await Promise.all([api('/api/staff/users'), allCourses(), api('/api/staff/enrolments')]);
    var students = res[0].users.filter(function (u) { return (u.role || 'student') === 'student'; });
    var courses = res[1].filter(function (c) { return c.price > 0 && !c.comingSoon; });
    var history = res[2].enrolments;
    var st = enrolState = { user: students.filter(function (u) { return u.id === userId; })[0] || null, info: null, rows: [], seq: 0 };
    var today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
    var radio = function (v, title, sub, on) { return '<label class="en-mode"><input type="radio" name="mode" value="' + v + '"' + (on ? ' checked' : '') + '><span><b>' + title + '</b><small>' + sub + '</small></span></label>'; };
    setView(head('People', 'Enrol a student', 'For someone who already has an account and paid you directly. Record how they paid and the course opens straight away.') +
      '<form class="box en-form" id="enrol-form" autocomplete="off">' +
        '<h2>1. Student and course</h2>' +
        '<div class="field"><label for="en-q">Student</label><input class="input" id="en-q" type="search" placeholder="Search by name, email or phone number"><div id="en-results" class="en-results"></div><div id="en-chosen"></div></div>' +
        '<div class="field"><label for="en-course">Course</label><select class="input" id="en-course" name="courseId"><option value="">Choose a course</option>' +
          courses.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.title) + ' (' + naira(c.price) + ')</option>'; }).join('') + '</select></div>' +
        '<div id="en-alert" class="en-alert" role="alert" hidden></div>' +
        '<div id="en-pay" hidden>' +
          '<h2>2. How are they paying?</h2>' +
          '<div class="en-modes">' + radio('full', 'Paid in full', 'The whole fee has been received', true) + radio('installment', 'Installments', '2 or 3 payments on set dates') + radio('part', 'Part payment', 'Any amount now, balance later') + '</div>' +
          '<div class="grid-3"><div class="field"><label>Agreed fee (₦)</label><input class="input" name="totalNaira" type="number" min="1" step="1" inputmode="numeric" required><span class="hint" id="en-price"></span></div>' +
            '<div class="field" id="en-reason" hidden><label>Why is the fee different?</label><input class="input" name="priceReason" maxlength="200" placeholder="e.g. Discount agreed with the director"></div></div>' +
          '<div id="en-inst" hidden><div class="grid-3"><div class="field"><label>Number of installments</label><select class="input" name="count"><option value="2">2 (60% / 40%)</option><option value="3">3 (50% / 30% / 20%)</option></select></div>' +
            '<div class="field"><label>Installments already paid</label><select class="input" name="paidCount"></select></div></div><div id="en-rows"></div></div>' +
          '<div id="en-part" hidden><div class="grid-3"><div class="field"><label>Amount received now (₦)</label><input class="input" name="partPaid" type="number" min="1" step="1" inputmode="numeric"></div>' +
            '<div class="field"><label>Balance due on</label><input class="input" name="partDue" type="date" min="' + today + '"></div></div></div>' +
          '<h2>3. Payment received</h2>' +
          '<div class="grid-3"><div class="field"><label>Paid by</label><select class="input" name="method"><option value="transfer">Bank transfer</option><option value="cash">Cash</option><option value="pos">POS</option><option value="other">Other</option></select></div>' +
            '<div class="field"><label>Date received</label><input class="input" name="receivedOn" type="date" max="' + today + '" value="' + today + '" required></div>' +
            '<div class="field"><label>Receipt or transfer reference</label><input class="input" name="bankRef" maxlength="60" placeholder="Optional"></div></div>' +
          '<div class="field"><label>Private note</label><textarea class="input" name="note" maxlength="300" placeholder="Optional. Only admins see this."></textarea></div>' +
          '<div class="en-summary" id="en-summary" aria-live="polite"></div>' +
          '<label class="en-confirm"><input type="checkbox" name="confirmed"> I have checked that this money has been received.</label>' +
          '<div class="row-actions"><button class="btn btn-solid" type="submit">Enrol student</button></div>' +
        '</div></form>' +
      '<section class="box"><h2>Enrolled by admin</h2><div class="table-wrap"><table class="tbl"><thead><tr><th>Student</th><th>Course</th><th>Money</th><th>Received</th><th>Recorded by</th><th></th></tr></thead><tbody>' +
      (history.length ? history.map(function (m) {
        var small = function (t) { return '<div class="muted" style="font-size:.8rem">' + t + '</div>'; };
        return '<tr data-id="' + esc(m.id) + '"><td><b>' + esc(m.student.name) + '</b>' + small(esc(m.student.email)) + '</td>' +
          '<td>' + esc(m.courseTitle) + small(({ full: 'Paid in full', installment: 'Installments', part: 'Part payment' })[m.mode] + (m.note ? ' · ' + esc(m.note) : '') + (m.priceReason ? ' · Fee: ' + esc(m.priceReason) : '')) + '</td>' +
          '<td>' + naira(m.paidNaira) + ' of ' + naira(m.totalNaira) + small(m.balanceNaira ? naira(m.balanceNaira) + ' left' : (m.status === 'reversed' ? 'Voided' : 'Nothing owed')) + '</td>' +
          '<td>' + esc(m.receivedOn) + small(esc(m.method) + (m.bankRef ? ' · ' + esc(m.bankRef) : '')) + '</td>' +
          '<td>' + esc(m.byName) + small(esc(fmt(m.createdAt))) + '</td>' +
          '<td>' + (m.status === 'reversed' ? '<span class="muted">Reversed by ' + esc(m.reversedByName) + '</span>' + small(esc(m.reverseReason)) : '<button type="button" class="btn btn-ghost btn-sm btn-danger" data-reverse>Reverse</button>') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">No one has been enrolled by hand yet.</td></tr>') + '</tbody></table></div></section>');

    var f = view.querySelector('#enrol-form'), el = f.elements, $ = function (id) { return view.querySelector('#' + id); };
    var mode = function () { return f.querySelector('input[name=mode]:checked').value; };
    var total = function () { return Number(el.totalNaira.value) || 0; };

    function showChosen() {
      $('en-chosen').innerHTML = st.user ? '<div class="en-chosen"><span><b>' + esc(st.user.name) + '</b><small>' + esc(st.user.email) + (st.user.whatsapp ? ' · ' + esc(st.user.whatsapp) : '') + '</small></span><button type="button" class="btn btn-ghost btn-sm" id="en-change">Change</button></div>' : '';
      $('en-q').hidden = !!st.user; $('en-results').innerHTML = '';
      if (st.user) $('en-change').addEventListener('click', function () { st.user = null; showChosen(); load(); $('en-q').value = ''; $('en-q').focus(); });
    }
    function search() {
      var q = $('en-q').value.trim().toLowerCase(), digits = q.replace(/\D/g, '').replace(/^0/, '');
      var found = q.length < 2 ? [] : students.filter(function (u) {
        return (u.name + ' ' + u.email).toLowerCase().indexOf(q) >= 0 || (digits.length >= 4 && (String(u.phone || '').replace(/\D/g, '') + ' ' + String(u.whatsapp || '')).indexOf(digits) >= 0);
      }).slice(0, 8);
      $('en-results').innerHTML = found.map(function (u) { return '<button type="button" data-id="' + esc(u.id) + '"><b>' + esc(u.name) + '</b><small>' + esc(u.email) + '</small></button>'; }).join('') +
        (q.length >= 2 && !found.length ? '<p class="muted small">No student account matches. They need to sign up on the website first.</p>' : '');
    }
    /* Ask the server about this student + course. keepFee re-reads only the suggested dates after the fee is edited. */
    async function load(keepFee) {
      var mine = ++st.seq, alert = $('en-alert');
      st.info = null; alert.hidden = true; $('en-pay').hidden = true;
      if (!st.user || !el.courseId.value) return;
      var info;
      try { info = await api('/api/staff/enrolments/options?userId=' + encodeURIComponent(st.user.id) + '&courseId=' + encodeURIComponent(el.courseId.value) + (keepFee ? '&total=' + total() : '')); }
      catch (e) { if (mine === st.seq) { alert.textContent = e.message; alert.hidden = false; } return; }
      if (mine !== st.seq) return;
      st.info = info;
      if (info.blocker) { alert.textContent = info.blocker; alert.hidden = false; return; }
      if (info.openOrders) { alert.textContent = 'This student started a checkout for this course but sent no receipt. It will be cancelled when you enrol them.'; alert.hidden = false; }
      $('en-pay').hidden = false;
      if (!keepFee) el.totalNaira.value = info.priceNaira;
      $('en-price').textContent = 'Price for this student: ' + naira(info.priceNaira);
      resetRows();
    }
    function resetRows() {
      var n = Number(el.count.value), keep = Math.min(Number(el.paidCount.value) || 1, n - 1);
      el.paidCount.innerHTML = Array.from({ length: n - 1 }, function (_, i) { return '<option value="' + (i + 1) + '">' + (i + 1) + ' of ' + n + '</option>'; }).join('');
      el.paidCount.value = String(keep);
      st.rows = st.info.schedules[n].map(function (r) { return { amountNaira: r.amountNaira, dueOn: r.dueOn, note: r.note }; });
      if (!el.partDue.value) el.partDue.value = st.info.schedules[2][1].dueOn;
      drawRows(); update();
    }
    function drawRows() {
      var paid = Number(el.paidCount.value);
      $('en-rows').innerHTML = '<div class="en-rows">' + st.rows.map(function (r, i) {
        var done = i < paid;
        return '<div class="en-row"><b>Installment ' + (i + 1) + '</b><label>Amount (₦)<input class="input" type="number" min="1" step="1" inputmode="numeric" data-amount="' + i + '" value="' + r.amountNaira + '"></label>' +
          (done ? '<span class="en-paid">Paid</span>' : '<label>Due on<input class="input" type="date" min="' + st.info.today + '" data-due="' + i + '" value="' + esc(r.dueOn) + '">' + (r.note ? '<small>Suggested: ' + esc(r.note) + '</small>' : '') + '</label>') + '</div>';
      }).join('') + '</div>';
    }
    function schedule() {
      if (mode() === 'part') { var a = Number(el.partPaid.value) || 0; return [{ amountNaira: a }, { amountNaira: total() - a, dueOn: el.partDue.value }]; }
      return mode() === 'installment' ? st.rows.map(function (r) { return { amountNaira: r.amountNaira, dueOn: r.dueOn }; }) : null;
    }
    function update() {
      if (!st.info) return;
      var m = mode(), t = total(), rows = schedule(), box = $('en-summary'), text = '', bad = false;
      $('en-inst').hidden = m !== 'installment'; $('en-part').hidden = m !== 'part';
      $('en-reason').hidden = t === st.info.priceNaira || !t;
      if (!t) { text = 'Enter the agreed fee.'; bad = true; }
      else if (m === 'full') text = 'Receiving ' + naira(t) + ' now. Nothing will be owed.';
      else {
        var paid = m === 'part' ? 1 : Number(el.paidCount.value);
        var sum = rows.reduce(function (s, r) { return s + r.amountNaira; }, 0), now = rows.slice(0, paid).reduce(function (s, r) { return s + r.amountNaira; }, 0);
        if (m === 'part' && (now < 1 || now >= t)) { text = 'The amount received must be above zero and less than the fee.'; bad = true; }
        else if (sum !== t) { text = 'The installments add up to ' + naira(sum) + ', but the fee is ' + naira(t) + '.'; bad = true; }
        else {
          text = 'Receiving ' + naira(now) + ' now. ' + naira(t - now) + ' still owed. Access pauses automatically if a payment is missed.';
          var end = st.info.courseEndsOn, last = rows[rows.length - 1].dueOn;
          if (end && last > end) text += ' Note: the last due date is after the course ends (' + end + ').';
        }
      }
      box.textContent = text; box.classList.toggle('bad', bad);
      f.querySelector('button[type=submit]').disabled = bad;
    }

    $('en-q').addEventListener('input', search);
    $('en-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });
    $('en-results').addEventListener('click', function (e) {
      var b = e.target.closest('[data-id]'); if (!b) return;
      st.user = students.filter(function (u) { return u.id === b.getAttribute('data-id'); })[0]; showChosen(); load();
    });
    el.courseId.addEventListener('change', function () { el.partDue.value = ''; el.partPaid.value = ''; load(); });
    el.count.addEventListener('change', resetRows);
    el.paidCount.addEventListener('change', function () { drawRows(); update(); });
    el.totalNaira.addEventListener('change', function () { if (total() > 0) load(true); });
    f.addEventListener('input', function (e) {
      var a = e.target.getAttribute('data-amount'), d = e.target.getAttribute('data-due');
      if (a !== null) st.rows[a].amountNaira = Number(e.target.value) || 0;
      if (d !== null) st.rows[d].dueOn = e.target.value;
      update();
    });
    f.addEventListener('change', update);
    bindForm('#enrol-form', async function () {
      if (!st.user || !st.info || st.info.blocker) return;
      if (!el.confirmed.checked) throw new Error('Tick the box to confirm the money has been received.');
      var course = el.courseId.options[el.courseId.selectedIndex].text;
      if (!window.confirm('Enrol ' + st.user.name + ' on ' + course + '?\n\n' + $('en-summary').textContent)) return;
      await api('/api/staff/enrolments', { method: 'POST', timeout: 30000, body: { userId: st.user.id, courseId: el.courseId.value, mode: mode(), totalNaira: total(), priceReason: el.priceReason.value.trim(),
        schedule: schedule(), paidCount: Number(el.paidCount.value), method: el.method.value, receivedOn: el.receivedOn.value, bankRef: el.bankRef.value.trim(), note: el.note.value.trim(), confirmed: true } });
      liveDirty = false; toast(st.user.name + ' is now enrolled.');
      if (location.hash === '#enrol') renderEnrol(); else location.hash = '#enrol';
    });
    view.querySelectorAll('[data-reverse]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var why = window.prompt('Reverse this enrolment? The course closes and the recorded money is removed from your totals. Reason:', '');
        if (!why) return;
        b.disabled = true;
        try { await api('/api/staff/enrolments/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')) + '/reverse', { method: 'POST', body: { reason: why } }); toast('Enrolment reversed.'); renderEnrol(); }
        catch (e) { toast(e.message, 'err'); b.disabled = false; }
      });
    });
    showChosen();
    if (!st.user) search();
  }

  /* ---------- Installment plans (admin) ---------- */
  var planFilter = 'attention';
  var PLAN_WORDS = { on_track: 'On track', due_soon: 'Due soon', overdue: 'Overdue', paused: 'Access paused', defaulted: 'Needs your decision', completed: 'Fully paid', cancelled: 'Closed', refund_review: 'Refund review', pending: 'First payment not made' };
  async function renderInstallments() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Installments';
    var r = await api('/api/staff/plans?status=' + encodeURIComponent(planFilter)), s = r.summary;
    var chip = function (k, label) { return '<button type="button" class="btn ' + (planFilter === k ? 'btn-solid' : 'btn-ghost') + ' btn-sm" data-pfilter="' + k + '">' + label + '</button>'; };
    setView(head('Money', 'Installments', 'Students paying in parts. Late students are listed first. Access pauses by itself when a payment is overdue, and opens again when you approve their payment.') +
      '<section class="kpis"><div class="stat-card"><span>Open plans</span><b>' + s.active + '</b></div><div class="stat-card"><span>Late</span><b>' + s.attention + '</b></div><div class="stat-card"><span>Access paused</span><b>' + s.paused + '</b></div>' +
      '<div class="stat-card"><span>Still to collect</span><b>' + naira(s.outstandingNaira) + '</b></div><div class="stat-card"><span>Overdue now</span><b>' + naira(s.overdueNaira) + '</b></div></section>' +
      '<div class="row-actions" style="margin-bottom:14px">' + chip('attention', 'Needs attention') + chip('active', 'All open') + chip('completed', 'Fully paid') + chip('cancelled', 'Closed') + chip('all', 'Everything') + '</div>' +
      '<section class="box"><div class="table-wrap"><table class="tbl"><thead><tr><th>Student</th><th>Course</th><th>Paid</th><th>Next payment</th><th>Status</th><th></th></tr></thead><tbody>' +
      (r.plans.length ? r.plans.map(function (p) {
        var msg = 'Hello ' + (p.student.name || '').split(' ')[0] + ', this is DEBONE Academy. A reminder that your payment of ' + (p.next ? naira(p.next.amountNaira) : '') + ' for ' + p.title + (p.next ? ' was due on ' + p.next.dueLabel : '') + '. You can pay from Payments in your dashboard. Please tell us if you need any help.';
        var link = waLink(p.student, msg), open = p.status === 'active';
        return '<tr data-id="' + esc(p.id) + '"><td><b>' + esc(p.student.name) + '</b><div class="muted" style="font-size:.8rem">' + esc(p.student.email) + '</div></td>' +
          '<td>' + esc(p.title) + '<div class="muted" style="font-size:.8rem">' + (p.kind === 'bundle' ? 'Bundle · ' : '') + p.count + ' installments · ' + naira(p.totalNaira) + '</div></td>' +
          '<td>' + p.paidCount + ' of ' + p.count + '<div class="muted" style="font-size:.8rem">' + naira(p.paidNaira) + ' paid · ' + naira(p.balanceNaira) + ' left</div></td>' +
          '<td>' + (p.next ? naira(p.next.amountNaira) + '<div class="muted" style="font-size:.8rem">' + esc(p.next.dueLabel) + (p.daysLate > 0 ? ' · ' + p.daysLate + ' day(s) late' : '') + '</div>' : '<span class="muted">None</span>') + '</td>' +
          '<td><span class="pl-pill ' + esc(p.health) + '">' + esc(PLAN_WORDS[p.health] || p.health) + '</span>' + (p.receiptWaiting ? '<div class="muted" style="font-size:.8rem">Receipt waiting in Payments</div>' : '') + (p.note ? '<div class="muted" style="font-size:.8rem">' + esc(p.note) + '</div>' : '') + '</td>' +
          '<td><div class="row-actions">' + (link ? '<a class="btn btn-ghost btn-sm" href="' + esc(link) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
          (open ? '<button class="btn btn-ghost btn-sm" type="button" data-act="record" data-next="' + (p.next ? p.next.amountNaira : '') + '">Record payment</button><button class="btn btn-ghost btn-sm" type="button" data-act="extend">More time</button><button class="btn btn-ghost btn-sm btn-danger" type="button" data-act="cancel">Close plan</button>' : '') + '</div></td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">Nothing here. When a student is late, they appear in this list.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-pfilter]').forEach(function (b) { b.addEventListener('click', function () { planFilter = b.getAttribute('data-pfilter'); renderInstallments(); }); });
    view.querySelectorAll('[data-act]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.closest('tr').getAttribute('data-id'), act = b.getAttribute('data-act'), body = { action: act };
        if (act === 'record') {
          var due = b.getAttribute('data-next');
          var got = window.prompt('How much did you receive (₦)? Use this for cash or a transfer you have already confirmed. Enter less than the next payment to record a part payment.', due);
          if (got === null) return;
          body.amountNaira = Number(String(got).replace(/[,\s₦]/g, ''));
          if (!body.amountNaira) { toast('Enter the amount as a number.', 'err'); return; }
        }
        if (act === 'extend') { var d = window.prompt('Give how many more days to pay (1 to 30)?', '7'); if (!d) return; body.days = Number(d); }
        if (act === 'cancel') { var why = window.prompt('Close this plan and remove the student’s access. Money already paid is not refunded automatically. Reason:', ''); if (!why) return; body.reason = why; }
        b.disabled = true;
        try { await api('/api/staff/plans/' + encodeURIComponent(id), { method: 'PATCH', body: body }); toast('Done.'); renderInstallments(); }
        catch (e) { toast(e.message, 'err'); b.disabled = false; }
      });
    });
  }

  /* ---------- Payments (admin) ---------- */
  async function renderPayments() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Payments';
    var r = await api('/api/staff/payments');
    var ok = r.payments.filter(function (p) { return p.status === 'success'; });
    var total = ok.reduce(function (s, p) { return s + p.amount; }, 0);
    setView(head('Money', 'Payments', 'Every enrolment payment, with its confirmation status.') +
      '<section class="kpis"><div class="stat-card"><span>Confirmed</span><b>' + ok.length + '</b></div><div class="stat-card"><span>Total received</span><b>' + naira(total) + '</b></div></section>' +
      '<section class="box"><div class="table-wrap"><table class="tbl"><thead><tr><th>Student</th><th>Course</th><th>Amount</th><th>Status</th><th>Reference</th><th>Date</th></tr></thead><tbody>' +
      (r.payments.length ? r.payments.map(function (p) {
        return '<tr><td><b>' + esc(p.studentName) + '</b><div class="muted" style="font-size:.8rem">' + esc(p.studentEmail) + '</div></td><td>' + esc(p.courseTitle) + (p.installment ? '<div class="muted" style="font-size:.8rem">' + esc(p.installment) + '</div>' : '') + '</td><td>' + naira(p.amount) + '</td>' +
          '<td><span class="status ' + esc(p.status) + '">' + esc(p.status) + '</span></td><td style="font-size:.8rem">' + esc(p.reference) + '</td><td>' + esc(fmt(p.createdAt)) + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">No payments yet.</td></tr>') +
      '</tbody></table></div></section>');
  }

  /* ---------- Restore (bin) pop-up, shared by every page that has "Delete all" ---------- */
  var RESTORE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
  function restoreButton(id, count) {
    return '<button class="btn btn-ghost btn-restore" type="button" id="' + id + '">' + RESTORE_ICON + 'Restore deleted' + (count ? ' <span class="rs-count">' + count + '</span>' : '') + '</button>';
  }
  function openRestore(kind, noun, onDone) {
    DModal.open({ size: 'md', eyebrow: 'Restore', title: 'Restore deleted ' + noun, body: '<div class="rs-box" id="rs-box"><p class="muted">Loading…</p></div>',
      onMount: function (box, inst) {
        var wrap = box.querySelector('#rs-box');
        function draw(items, keepDays) {
          if (!items.length) { wrap.innerHTML = '<div class="rs-empty"><b>Nothing to restore</b><p class="muted">When you delete ' + esc(noun) + ' they wait here for ' + keepDays + ' days, so you can bring them back.</p></div><div class="sub-actions"><button type="button" class="btn btn-ghost" data-close>Close</button></div>'; wrap.querySelector('[data-close]').addEventListener('click', function () { inst.close(); }); return; }
          wrap.innerHTML = '<p class="muted rs-note">' + items.length + ' deleted ' + (items.length === 1 ? noun.replace(/s$/, '') : noun) + ' kept for ' + keepDays + ' days. Restored items come back exactly as they were' + (kind === 'product' ? ', in their old place in the shop' : '') + '.</p>' +
            '<ul class="rs-list">' + items.map(function (it) {
              return '<li><div class="rs-info"><b>' + esc(it.title) + '</b>' + (it.sub ? '<span class="muted small">' + esc(it.sub) + '</span>' : '') + '<span class="muted small">Deleted ' + esc(fmt(it.deletedAt)) + '</span></div>' +
                '<button type="button" class="btn btn-ghost btn-sm" data-rs="' + esc(it.id) + '">Restore</button></li>';
            }).join('') + '</ul>' +
            '<p class="form-error" id="rs-err" role="alert"></p>' +
            '<div class="sub-actions rs-actions"><button type="button" class="btn btn-ghost btn-danger" id="rs-empty">Remove for good</button><button type="button" class="btn btn-solid" id="rs-all">Restore all (' + items.length + ')</button></div>';
          var err = wrap.querySelector('#rs-err');
          async function run(body, okMsg) {
            err.textContent = '';
            wrap.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
            try {
              var r = await api('/api/staff/trash/restore', { method: 'POST', body: Object.assign({ kind: kind }, body), timeout: 60000 });
              toast((r.restored || 0) + ' restored.' + (r.skipped ? ' ' + r.skipped + ' skipped (already there).' : ''));
              inst.close(); onDone();
            } catch (ex) { err.textContent = ex.message; wrap.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); }
          }
          wrap.querySelector('#rs-all').addEventListener('click', function () { run({ all: true }); });
          wrap.querySelectorAll('[data-rs]').forEach(function (b) { b.addEventListener('click', function () { run({ ids: [b.getAttribute('data-rs')] }); }); });
          wrap.querySelector('#rs-empty').addEventListener('click', async function () {
            if (!window.confirm('Remove these ' + items.length + ' ' + noun + ' for good? They can no longer be restored.')) return;
            try { await api('/api/staff/trash?kind=' + kind + '&confirm=EMPTY-BIN', { method: 'DELETE' }); toast('Removed for good.'); inst.close(); onDone(); }
            catch (ex) { err.textContent = ex.message; }
          });
        }
        api('/api/staff/trash?kind=' + kind).then(function (r) { draw(r.items || [], r.keepDays || 90); })
          .catch(function (ex) { wrap.innerHTML = '<p class="form-error">' + esc(ex.message) + '</p>'; });
      } });
  }
  function binCount(kind) { return api('/api/staff/trash?kind=' + kind).then(function (r) { return (r.items || []).length; }).catch(function () { return 0; }); }

  /* ---------- Announcements (admin) ---------- */
  async function renderAnnounce() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Announcements';
    var both = await Promise.all([api('/api/staff/announcements'), binCount('announcement')]);
    var r = both[0], binned = both[1];
    var list = r.announcements || [];
    var TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    setView(head('News', 'Announcements', 'Post news to every student dashboard.') +
      '<section class="box"><form class="form-grid" id="ann-form">' +
        '<div class="field"><label>Title</label><input class="input" name="title" required maxlength="120"></div>' +
        '<div class="field"><label>Message</label><textarea class="input" name="body" maxlength="500"></textarea></div>' +
        '<div><button class="btn btn-solid" type="submit">Post announcement</button></div></form></section>' +
      '<div class="dt-tools" style="margin-top:22px"><span class="muted">' + list.length + ' posted announcement' + (list.length === 1 ? '' : 's') + '</span>' +
        '<span class="dt-tools-btns">' + restoreButton('ann-restore', binned) + (list.length ? '<button class="btn btn-ghost btn-danger" type="button" id="ann-delall">Delete all</button>' : '') + '</span></div>' +
      '<section class="ann-list">' + (list.length ? list.map(function (a, i) {
        return '<article class="ann-item" style="--i:' + Math.min(i, 12) + '"><div class="ann-main"><b>' + esc(a.title) + '</b>' + (a.body ? '<p>' + esc(a.body) + '</p>' : '') +
          '<span class="muted small">' + (a.createdAt ? esc(fmt(a.createdAt)) : '') + '</span></div>' +
          '<button class="btn btn-ghost btn-sm btn-danger ann-del" type="button" data-ann-del="' + esc(a.id) + '" aria-label="Delete announcement: ' + esc(a.title) + '">' + TRASH + 'Delete</button></article>';
      }).join('') : '<p class="muted ann-empty">No announcements posted yet.</p>') + '</section>');
    bindForm('#ann-form', async function (f) {
      await api('/api/staff/announcements', { method: 'POST', body: { title: fv(f, 'title'), body: fv(f, 'body') } });
      toast('Announcement posted.'); renderAnnounce();
    });
    view.querySelectorAll('[data-ann-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this announcement? Students will no longer see it. You can restore it later.')) return;
        b.disabled = true;
        try { await api('/api/staff/announcements/' + encodeURIComponent(b.getAttribute('data-ann-del')), { method: 'DELETE' }); toast('Announcement deleted. You can restore it from Restore deleted.'); renderAnnounce(); }
        catch (e) { toast(e.message, 'err'); b.disabled = false; }
      });
    });
    document.getElementById('ann-restore').addEventListener('click', function () { openRestore('announcement', 'announcements', renderAnnounce); });
    var all = document.getElementById('ann-delall');
    if (all) all.addEventListener('click', function () {
      DModal.open({ size: 'sm', eyebrow: 'Danger zone', title: 'Delete all ' + list.length + ' announcements?', body:
        '<form class="sub-form" id="aa-form" novalidate><p class="da-warn">Every announcement will disappear from all student dashboards. You can bring them back with the Restore deleted button.</p>' +
        '<div class="field"><label>Type <b>DELETE</b> to confirm</label><input class="input" id="aa-input" autocomplete="off" spellcheck="false" placeholder="DELETE"></div>' +
        '<p class="form-error" id="aa-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid btn-danger-solid" id="aa-go" disabled>Delete all announcements</button></div></form>',
        onMount: function (box, inst) {
          var input = box.querySelector('#aa-input'), go = box.querySelector('#aa-go'), err = box.querySelector('#aa-err');
          input.focus();
          input.addEventListener('input', function () { go.disabled = input.value.trim() !== 'DELETE'; });
          box.querySelector('[data-cancel]').addEventListener('click', function () { inst.close(); });
          box.querySelector('#aa-form').addEventListener('submit', async function (e) {
            e.preventDefault();
            if (input.value.trim() !== 'DELETE') return;
            go.disabled = true; go.textContent = 'Deleting…'; err.textContent = '';
            try { var d = await api('/api/staff/announcements?confirm=DELETE-ALL', { method: 'DELETE' }); inst.close(); toast(d.deleted + ' announcements deleted. Use Restore deleted to bring them back.'); renderAnnounce(); }
            catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = 'Delete all announcements'; }
          });
        } });
    });
  }

  /* ---------- Newsletter (admin) ---------- */
  async function renderNewsletter() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Newsletter';
    var r = await api('/api/staff/newsletter');
    var rows = r.subscribers.map(function (n) {
      return '<tr><td>' + esc(n.email) + '</td><td>' + esc(fmt(n.createdAt)) + '</td><td><button class="btn btn-ghost btn-sm" type="button" data-unsub="' + esc(n.email) + '">Remove</button></td></tr>';
    }).join('');
    setView(head('Audience', 'Newsletter', 'People who joined the mailing list from the website footer.') +
      '<section class="box"><div class="toolbar"><b>' + r.subscribers.length + ' subscriber' + (r.subscribers.length === 1 ? '' : 's') + '</b>' +
      '<button class="btn btn-solid btn-sm" type="button" id="nl-export">Download CSV</button></div>' +
      '<div class="table-wrap"><table class="tbl"><thead><tr><th>Email</th><th>Joined</th><th></th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="3" class="muted">No subscribers yet.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('nl-export').addEventListener('click', function () {
      var csv = 'email,joined\n' + r.subscribers.map(function (n) { return n.email + ',' + n.createdAt; }).join('\n');
      var blob = new Blob([csv], { type: 'text/csv' });
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a'); link.href = url; link.download = 'debone-newsletter.csv';
      document.body.appendChild(link); link.click(); link.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
    view.querySelectorAll('[data-unsub]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Remove this subscriber?')) return;
        try { await api('/api/staff/newsletter?email=' + encodeURIComponent(b.getAttribute('data-unsub')), { method: 'DELETE' }); toast('Removed.'); renderNewsletter(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Shop products (admin) ---------- */
  function itemImageField(item, label, required) {
    return '<div class="field"><label>' + label + '</label><div class="img-up"><div class="img-prev" id="if-prev">' +
      (item && item.image ? '<img src="' + esc(item.image) + '" alt="">' : '<span>No photo yet</span>') + '</div>' +
      '<div class="img-up-side"><input type="file" id="if-file" accept="image/jpeg,image/png,image/webp" class="input"' + (required && !(item && item.image) ? ' required' : '') + '>' +
      '<p class="muted small">JPG, PNG or WebP, under 200 KB.</p>' + (item && item.image ? '<button type="button" class="btn btn-ghost btn-sm" id="if-remove">Remove photo</button>' : '') + '</div></div></div>';
  }
  function bindImageField(box, onRemove) {
    var file = box.querySelector('#if-file');
    file.addEventListener('change', function () {
      if (!file.files[0]) return;
      readImage(file.files[0]).then(function (url) {
        box.querySelector('#if-prev').innerHTML = '<img src="' + url + '" alt="">';
        box.querySelector('#if-prev').dataset.picked = url;
      }).catch(function (e) { toast(e.message, 'err'); });
    });
    var rm = box.querySelector('#if-remove');
    if (rm && onRemove) rm.addEventListener('click', onRemove);
  }
  async function saveImage(url, data) { return api(url, { method: 'POST', body: { data: data } }); }

  function productForm(cats, item) {
    var isNew = !item, it = item || {};
    DModal.open({ size: 'lg', eyebrow: isNew ? 'New product' : 'Edit product', title: isNew ? 'Add a product to the shop' : esc(it.name), body:
      '<form class="sub-form" id="pf" novalidate>' +
        '<div class="grid-2"><div class="field"><label>Product name</label><input class="input" name="name" required maxlength="120" value="' + esc(it.name || '') + '"></div>' +
        '<div class="field"><label>Category</label><select class="input" name="cat">' + cats.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === it.cat ? ' selected' : '') + '>' + esc(c.label) + '</option>'; }).join('') + '</select></div></div>' +
        '<div class="field"><label>Short summary (shown on the card)</label><input class="input" name="summary" maxlength="200" value="' + esc(it.summary || '') + '"></div>' +
        '<div class="field"><label>Full description</label><textarea class="input" name="description" rows="9" maxlength="2000">' + esc(it.description || '') + '</textarea><p class="muted small">Leave a blank line between paragraphs. Start a line with "- " to make it a bullet point under Highlights.</p></div>' +
        '<div class="grid-2"><div class="field"><label>Price in naira (blank = price on request)</label><input class="input" type="number" name="price" min="0" value="' + (it.price == null ? '' : it.price) + '"></div></div>' +
        itemImageField(it, 'Product photo', false) +
        '<p class="form-error" id="pf-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid" id="pf-go">' + (isNew ? 'Create product' : 'Save changes') + '</button></div></form>',
      onMount: function (box, inst) {
        var removed = false;
        bindImageField(box, async function () {
          if (!window.confirm('Remove this photo from the product?')) return;
          try { await api('/api/staff/products/' + encodeURIComponent(it.id) + '/image', { method: 'DELETE' }); toast('Photo removed.'); inst.close(); renderProducts(); }
          catch (e) { toast(e.message, 'err'); }
        });
        box.querySelector('[data-cancel]').addEventListener('click', inst.close);
        box.querySelector('#pf').addEventListener('submit', async function (e) {
          e.preventDefault();
          var f = e.target, err = box.querySelector('#pf-err'); err.textContent = '';
          var body = { name: fv(f, 'name'), cat: fv(f, 'cat'), summary: fv(f, 'summary'), description: fv(f, 'description'), price: fv(f, 'price') };
          var picked = box.querySelector('#if-prev').dataset.picked;
          var go = box.querySelector('#pf-go'); go.disabled = true; go.textContent = 'Saving…';
          try {
            var saved;
            if (isNew) saved = (await api('/api/staff/products', { method: 'POST', body: body })).product;
            else saved = (await api('/api/staff/products/' + encodeURIComponent(it.id), { method: 'PATCH', body: body })).product;
            if (picked) await saveImage('/api/staff/products/' + encodeURIComponent(saved.id) + '/image', picked);
            inst.close();
            toast(isNew ? 'Product added to the shop.' : 'Product saved.');
            renderProducts();
          } catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = isNew ? 'Create product' : 'Save changes'; }
        });
      } });
  }

  async function renderProducts() {
    crumb.textContent = 'Shop products';
    var both = await Promise.all([api('/api/products'), binCount('product')]);
    var d = both[0], binned = both[1];
    var cats = d.categories;
    var catLabel = function (id) { var c = cats.find(function (x) { return x.id === id; }); return c ? c.label : id; };
    setView(head('Shop', 'Shop products', 'Add, edit and remove the products customers see in the shop.') +
      '<div class="dt-tools"><span class="muted">' + d.products.length + ' products <span class="ord-hint">· Drag the handle, type a position, or use the arrows to choose the order customers see in the shop.</span> <b class="ord-state" id="ord-state" aria-live="polite"></b></span><span class="dt-tools-btns">' +
      restoreButton('p-undo', binned) +
      (d.products.length ? '<button class="btn btn-ghost btn-danger" type="button" id="p-delall">Delete all</button>' : '<button class="btn btn-ghost" type="button" id="p-restore">Restore the original catalogue</button>') +
      '<button class="btn btn-solid" type="button" id="p-new">Add product</button></span></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th class="ord-h">Order</th><th>Product</th><th>Category</th><th>Price</th><th>Photo</th><th></th></tr></thead><tbody>' +
      d.products.map(function (p, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(p.id) + '"><td class="ord-cell"><div class="ord"><button type="button" class="ord-grip" aria-label="Drag to reorder ' + esc(p.name) + '" title="Drag to move"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></button><input class="ord-n" type="number" min="1" max="' + d.products.length + '" value="' + (i + 1) + '" aria-label="Position of ' + esc(p.name) + ' in the shop"><span class="ord-ud"><button type="button" data-mv="-1" aria-label="Move up">&#9650;</button><button type="button" data-mv="1" aria-label="Move down">&#9660;</button></span></div></td><td><div class="thumb-cell">' + (p.image ? '<img src="' + esc(p.image) + '" alt="">' : '<span class="thumb-empty">No photo</span>') +
          '<div><b>' + esc(p.name) + '</b><p class="muted small">' + esc(p.summary || '') + '</p></div></div></td>' +
          '<td>' + esc(catLabel(p.cat)) + '</td><td>' + (p.price ? naira(p.price) : '<span class="muted">On request</span>') + '</td>' +
          '<td>' + (p.hasImage ? '<span class="gpill pass">Uploaded</span>' : p.image ? '<span class="gpill none">Stock photo</span>' : '<span class="gpill none">None</span>') + '</td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(p.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(p.id) + '">Delete</button></td></tr>';
      }).join('') + (d.products.length ? '' : '<tr><td colspan="6" class="muted">The shop has no products.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('p-new').addEventListener('click', function () { productForm(cats, null); });
    document.getElementById('p-undo').addEventListener('click', function () { openRestore('product', 'products', renderProducts); });
    var delAll = document.getElementById('p-delall');
    if (delAll) delAll.addEventListener('click', function () {
      DModal.open({ size: 'sm', eyebrow: 'Danger zone', title: 'Delete all ' + d.products.length + ' products?', body:
        '<form class="sub-form" id="da-form" novalidate><p class="da-warn">This removes every product from the shop. Customers will see an empty shop until you add products again or press Restore deleted, which brings every product back with its photo and its place in the order.</p>' +
        '<div class="field"><label>Type <b>DELETE</b> to confirm</label><input class="input" id="da-input" autocomplete="off" spellcheck="false" placeholder="DELETE"></div>' +
        '<p class="form-error" id="da-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid btn-danger-solid" id="da-go" disabled>Delete all products</button></div></form>',
        onMount: function (box, inst) {
          var input = box.querySelector('#da-input'), go = box.querySelector('#da-go'), err = box.querySelector('#da-err');
          input.focus();
          input.addEventListener('input', function () { go.disabled = input.value.trim() !== 'DELETE'; });
          box.querySelector('[data-cancel]').addEventListener('click', function () { inst.close(); });
          box.querySelector('#da-form').addEventListener('submit', async function (e) {
            e.preventDefault();
            if (input.value.trim() !== 'DELETE') return;
            go.disabled = true; go.textContent = 'Deleting…'; err.textContent = '';
            try {
              var r = await api('/api/staff/products?confirm=DELETE-ALL', { method: 'DELETE', timeout: 60000 });
              inst.close(); toast(r.deleted + ' products deleted. Use Restore deleted to bring them back.'); renderProducts();
            } catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = 'Delete all products'; }
          });
        } });
    });
    var restore = document.getElementById('p-restore');
    if (restore) restore.addEventListener('click', async function () {
      restore.disabled = true;
      try { var r = await api('/api/staff/products/restore-defaults', { method: 'POST', body: {} }); toast(r.added + ' products restored.'); renderProducts(); }
      catch (ex) { toast(ex.message, 'err'); restore.disabled = false; }
    });
    /* ---- shop order: drag a row, type a position, or use the arrows. Saved straight away; the shop shows products in this order. ---- */
    (function () {
      var tb = view.querySelector('table.dt tbody'); if (!tb || !d.products.length) return;
      var state = document.getElementById('ord-state'), timer = 0, saving = Promise.resolve();
      function rows() { return Array.prototype.slice.call(tb.querySelectorAll('tr[data-id]')); }
      function renumber() { rows().forEach(function (r, i) { var n = r.querySelector('.ord-n'); if (n) n.value = i + 1; }); }
      function say(t, bad) { if (!state) return; state.textContent = t; state.className = 'ord-state' + (bad ? ' bad' : ''); clearTimeout(timer); if (!bad && t) timer = setTimeout(function () { state.textContent = ''; }, 2600); }
      function save() {
        var ids = rows().map(function (r) { return r.getAttribute('data-id'); });
        say('Saving order…');
        saving = saving.then(function () { return api('/api/staff/products/order', { method: 'PUT', body: { ids: ids } }); })
          .then(function () { say('Order saved ✓'); })
          .catch(function (e) { say('Not saved', true); toast(e.message, 'err'); renderProducts(); });
      }
      function moveTo(row, idx) {
        var all = rows(); idx = Math.max(0, Math.min(all.length - 1, idx));
        var cur = all.indexOf(row); if (cur === idx) { renumber(); return; }
        var ref = idx > cur ? all[idx].nextElementSibling : all[idx];
        tb.insertBefore(row, ref);
        row.classList.remove('ord-landed'); void row.offsetWidth; row.classList.add('ord-landed');
        renumber(); save();
        if (row.scrollIntoView) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      tb.addEventListener('change', function (e) {
        var n = e.target.closest && e.target.closest('.ord-n'); if (!n) return;
        var v = parseInt(n.value, 10); if (!isFinite(v)) return renumber();
        moveTo(n.closest('tr'), v - 1);
      });
      tb.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.classList.contains('ord-n')) { e.preventDefault(); e.target.blur(); } });
      tb.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-mv]'); if (!b) return;
        var row = b.closest('tr'); moveTo(row, rows().indexOf(row) + Number(b.getAttribute('data-mv')));
      });
      /* pointer drag (mouse, pen and touch) */
      var drag = null;
      tb.addEventListener('pointerdown', function (e) {
        var g = e.target.closest && e.target.closest('.ord-grip'); if (!g || e.button > 0) return;
        e.preventDefault();
        var row = g.closest('tr'), rect = row.getBoundingClientRect();
        drag = { row: row, startIdx: rows().indexOf(row), dy: e.clientY - rect.top, id: e.pointerId };
        row.classList.add('ord-drag'); document.body.classList.add('ord-dragging');
        try { g.setPointerCapture(e.pointerId); } catch (x) {}
        loop();
      });
      var lastY = 0;
      tb.addEventListener('pointermove', function (e) {
        if (!drag) return; lastY = e.clientY;
        var r = drag.row, others = rows().filter(function (x) { return x !== r; }), target = null;
        for (var i = 0; i < others.length; i++) { var b = others[i].getBoundingClientRect(); if (e.clientY < b.top + b.height / 2) { target = others[i]; break; } }
        if (target !== r.nextElementSibling) { var before = {}; others.forEach(function (o) { before[o.getAttribute('data-id')] = o.getBoundingClientRect().top; });
          tb.insertBefore(r, target);
          others.forEach(function (o) { var dy = before[o.getAttribute('data-id')] - o.getBoundingClientRect().top; if (dy) { o.style.transition = 'none'; o.style.transform = 'translateY(' + dy + 'px)'; requestAnimationFrame(function () { o.style.transition = 'transform .25s cubic-bezier(.2,.8,.2,1)'; o.style.transform = ''; }); } });
          renumber(); }
      });
      function loop() { /* edge auto-scroll while dragging */
        if (!drag) return;
        if (lastY && lastY < 90) window.scrollBy(0, -14); else if (lastY && window.innerHeight - lastY < 90) window.scrollBy(0, 14);
        requestAnimationFrame(loop);
      }
      function end() {
        if (!drag) return; var r = drag.row, moved = rows().indexOf(r) !== drag.startIdx;
        r.classList.remove('ord-drag'); document.body.classList.remove('ord-dragging'); drag = null; lastY = 0;
        if (moved) { r.classList.add('ord-landed'); save(); }
      }
      tb.addEventListener('pointerup', end); tb.addEventListener('pointercancel', end);
    })();
    view.querySelectorAll('[data-edit]').forEach(function (b) {
      b.addEventListener('click', function () { productForm(cats, d.products.find(function (p) { return p.id === b.getAttribute('data-edit'); })); });
    });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this product from the shop? You can restore it later with Restore deleted.')) return;
        try { await api('/api/staff/products/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); toast('Product deleted. You can restore it from Restore deleted.'); renderProducts(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Selected work (homepage "Recent frames") ---------- */
  function workForm(item) {
    var isNew = !item, it = item || {};
    DModal.open({ size: 'lg', eyebrow: isNew ? 'New work' : 'Edit work', title: isNew ? 'Add to Recent frames' : esc(it.title), body:
      '<form class="sub-form" id="wf" novalidate>' +
        '<div class="grid-2"><div class="field"><label>Title</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><label>Category (filter button)</label><input class="input" name="category" list="wf-cats" required maxlength="30" value="' + esc(it.category || 'studio') + '"><datalist id="wf-cats"><option value="studio"><option value="editing"><option value="camera"><option value="drone"><option value="events"></datalist></div></div>' +
        '<div class="grid-2"><div class="field"><label>Label on the photo</label><input class="input" name="caption" maxlength="40" value="' + esc(it.caption || '') + '" placeholder="e.g. Studio"></div>' +
        '<div class="field"><label>Description for screen readers</label><input class="input" name="alt" maxlength="160" value="' + esc(it.alt || '') + '"></div></div>' +
        itemImageField(it, 'Work photo', true) +
        '<p class="form-error" id="wf-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid" id="wf-go">' + (isNew ? 'Add to the homepage' : 'Save changes') + '</button></div></form>',
      onMount: function (box, inst) {
        bindImageField(box, async function () {
          if (!window.confirm('Remove this photo? A work needs a photo to show on the homepage.')) return;
          toast('Upload a new photo to replace it.', 'err');
        });
        box.querySelector('[data-cancel]').addEventListener('click', inst.close);
        box.querySelector('#wf').addEventListener('submit', async function (e) {
          e.preventDefault();
          var f = e.target, err = box.querySelector('#wf-err'); err.textContent = '';
          var picked = box.querySelector('#if-prev').dataset.picked;
          if (isNew && !picked) { err.textContent = 'Please add a photo for this work.'; return; }
          var body = { title: fv(f, 'title'), category: fv(f, 'category'), caption: fv(f, 'caption'), alt: fv(f, 'alt') };
          var go = box.querySelector('#wf-go'); go.disabled = true; go.textContent = 'Saving…';
          try {
            var saved;
            if (isNew) { body.data = picked; saved = (await api('/api/staff/works', { method: 'POST', body: body })).work; }
            else { saved = (await api('/api/staff/works/' + encodeURIComponent(it.id), { method: 'PATCH', body: body })).work; if (picked) await saveImage('/api/staff/works/' + encodeURIComponent(it.id) + '/image', picked); }
            inst.close();
            toast(isNew ? 'Added. It is now showing in Recent frames.' : 'Work saved.');
            renderWorks();
          } catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = isNew ? 'Add to the homepage' : 'Save changes'; }
        });
      } });
  }

  async function renderWorks() {
    crumb.textContent = 'Selected work';
    var d = await api('/api/works');
    setView(head('Homepage', 'Selected work', 'These photos appear in “Recent frames” on the homepage. Newest work is shown first.') +
      '<div class="dt-tools"><span class="muted">' + d.works.length + ' works on the homepage</span><button class="btn btn-solid" type="button" id="w-new">Add work</button></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Photo</th><th>Title</th><th>Category</th><th>Label</th><th></th></tr></thead><tbody>' +
      (d.works.length ? d.works.map(function (w, i) {
        return '<tr style="--i:' + i + '"><td><div class="thumb-cell wide">' + (w.image ? '<img src="' + esc(w.image) + '" alt="">' : '<span class="thumb-empty">No photo</span>') + '</div></td>' +
          '<td><b>' + esc(w.title) + '</b></td><td><span class="gpill none">' + esc(w.category) + '</span></td><td>' + esc(w.caption || '') + '</td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(w.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(w.id) + '">Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No work yet. Add your first photo.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('w-new').addEventListener('click', function () { workForm(null); });
    view.querySelectorAll('[data-edit]').forEach(function (b) {
      b.addEventListener('click', function () { workForm(d.works.find(function (w) { return w.id === b.getAttribute('data-edit'); })); });
    });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Remove this work from the homepage?')) return;
        try { await api('/api/staff/works/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); toast('Removed from the homepage.'); renderWorks(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Site settings (admin) ---------- */
  var SETTING_FIELDS = [
    ['businessName', 'Business name', 'text'], ['tagline', 'Tagline under the logo', 'text'],
    ['phone1', 'Phone 1', 'tel'], ['phone2', 'Phone 2', 'tel'],
    ['whatsapp', 'WhatsApp number (with country code, no +)', 'text'], ['email', 'Email address', 'email'],
    ['address', 'Address', 'textarea'], ['hours', 'Opening hours', 'text'],
    ['facebook', 'Facebook link', 'url'], ['instagram', 'Instagram link', 'url'], ['tiktok', 'TikTok link', 'url'], ['youtube', 'YouTube link', 'url']
  ];
  async function renderSettings() {
    crumb.textContent = 'Site settings';
    var s = (await api('/api/settings')).settings;
    setView(head('Website', 'Site settings', 'Change phone numbers, WhatsApp, address and social links here. The website updates straight away.') +
      '<section class="box"><form class="sub-form" id="set-form">' +
        '<div class="grid-2">' + SETTING_FIELDS.filter(function (f) { return f[2] !== 'textarea'; }).map(function (f) {
          return '<div class="field"><label>' + esc(f[1]) + '</label><input class="input" type="' + (f[2] === 'tel' ? 'tel' : f[2]) + '" name="' + f[0] + '" value="' + esc(s[f[0]] || '') + '" maxlength="120"></div>';
        }).join('') + '</div>' +
        SETTING_FIELDS.filter(function (f) { return f[2] === 'textarea'; }).map(function (f) {
          return '<div class="field"><label>' + esc(f[1]) + '</label><textarea class="input" name="' + f[0] + '" rows="2" maxlength="240">' + esc(s[f[0]] || '') + '</textarea></div>';
        }).join('') +
        '<p class="form-error" id="set-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="submit" class="btn btn-solid" id="set-go">Save settings</button></div>' +
      '</form></section>');
    document.getElementById('set-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var f = e.target, err = document.getElementById('set-err'); err.textContent = '';
      var body = {};
      SETTING_FIELDS.forEach(function (x) { body[x[0]] = fv(f, x[0]); });
      body.announcementOn = false;
      body.announcement = ''; 
      var go = document.getElementById('set-go'); go.disabled = true; go.textContent = 'Saving…';
      try { await api('/api/staff/settings', { method: 'PUT', body: body }); toast('Settings saved. The website is updated.'); }
      catch (ex) { err.textContent = ex.message; }
      finally { go.disabled = false; go.textContent = 'Save settings'; }
    });
  }

  /* ---------- Set-up and backup (admin) ---------- */
  async function renderSetup() {
    crumb.textContent = 'Set-up and backup';
    var st = await api('/api/staff/status');
    var done = st.checks.filter(function (c) { return c.ok; }).length;
    setView(head('Launch', 'Set-up and backup', 'Everything that must be in place before the site goes live, and your backups.') +
      '<section class="box setup-top"><div><p class="eyebrow">Launch readiness</p><b class="setup-n">' + done + ' / ' + st.checks.length + '</b><p class="muted">' +
        (st.ready ? 'Everything is in place.' : 'Work through the items below. Each one says exactly what to do.') + '</p></div>' +
        '<div class="setup-counts"><div><b>' + st.counts.students + '</b><span>students</span></div><div><b>' + st.counts.courses + '</b><span>courses</span></div><div><b>' + st.counts.products + '</b><span>products</span></div><div><b>' + st.counts.works + '</b><span>works</span></div><div><b>' + st.counts.subscribers + '</b><span>subscribers</span></div></div></section>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Item</th><th>Status</th><th>What to do</th></tr></thead><tbody>' +
        st.checks.map(function (c, i) {
          return '<tr style="--i:' + i + '"><td><b>' + esc(c.label) + '</b></td><td><span class="gpill ' + (c.ok ? 'pass' : 'fail') + '">' + (c.ok ? 'Ready' : 'Needs action') + '</span></td><td class="muted">' + (c.ok ? '—' : esc(c.fix)) + '</td></tr>';
        }).join('') + '</tbody></table></div></section>' +
      '<section class="box backup-box"><div><p class="eyebrow">Backup</p><h3>Save a copy of all website data</h3><p class="muted">' +
        (st.lastBackup ? 'Last backup on the server: ' + esc(fmt(st.lastBackup)) : 'No backup has been made on the server yet.') + '</p></div>' +
        '<div class="row-actions"><button class="btn btn-ghost" type="button" id="bk-make">Create backup on the server</button><button class="btn btn-solid" type="button" id="bk-dl">Download backup file</button></div></section>');
    document.getElementById('bk-make').addEventListener('click', async function () {
      try { var r = await api('/api/staff/backup', { method: 'POST' }); toast('Backup saved on the server: ' + r.name); renderSetup(); }
      catch (e) { toast(e.message, 'err'); }
    });
    document.getElementById('bk-dl').addEventListener('click', function () {
      window.location.href = '/api/staff/backup/download';
    });
  }


  /* ---------- Page content: photos and text on the Studio, About and Services pages (admin) ---------- */
  var pcTab = 'studio';
  function readPageImage(file) {
    /* Bigger than the shop photos (1600 px wide), then squeezed until it is under the 200 KB limit */
    return new Promise(function (resolve, reject) {
      if (!file) return reject(new Error('Choose an image first.'));
      var img = new Image();
      img.onload = function () {
        var max = 1600, q = 0.84, url = '';
        for (var tries = 0; tries < 14; tries++) {
          var scale = Math.min(1, max / Math.max(img.width, img.height));
          var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
          var cx = c.getContext('2d'); cx.fillStyle = '#000'; cx.fillRect(0, 0, c.width, c.height); cx.drawImage(img, 0, 0, c.width, c.height);
          url = c.toDataURL('image/jpeg', q);
          var bytes = (url.length - url.indexOf(',') - 1) * 0.75;
          if (bytes <= 205 * 1024) return resolve(url);
          if (q > 0.56) q -= 0.08; else max = Math.round(max * 0.85);
        }
        reject(new Error('That photo is too detailed to shrink under 200 KB. Please try a smaller photo.'));
      };
      img.onerror = function () { reject(new Error('That file could not be read as an image.')); };
      var reader = new FileReader();
      reader.onload = function () { img.src = reader.result; };
      reader.readAsDataURL(file);
    });
  }
  function pcCard(s) {
    var k = esc(s.key), badge = s.changed ? '<span class="gpill pass">Changed</span>' : '<span class="gpill none">Original</span>';
    if (s.type === 'image') {
      return '<article class="pc-card pc-img" data-key="' + k + '"><div class="pc-prev"><img src="' + esc(s.image) + '" alt="" loading="lazy" onerror="this.style.opacity=.15"></div>' +
        '<div class="pc-body"><div class="pc-top"><b>' + esc(s.label) + '</b>' + badge + '</div>' +
        (s.hint ? '<p class="muted small">' + esc(s.hint) + ' JPG, PNG or WebP.</p>' : '') +
        '<div class="pc-actions"><label class="btn btn-solid btn-sm pc-file">Change photo<input type="file" accept="image/jpeg,image/png,image/webp" data-pc-file hidden></label>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-pc-link>Use image link</button>' +
        (s.changed ? '<button type="button" class="btn btn-ghost btn-sm" data-pc-reset>Back to original</button>' : '') + '</div>' +
        '<div class="pc-link" hidden><input class="input" type="url" data-pc-url placeholder="https://…" maxlength="600" aria-label="Image link"><button type="button" class="btn btn-solid btn-sm" data-pc-url-save>Use this link</button></div>' +
        '<div class="field"><label>Description for screen readers and Google</label><div class="pc-row"><input class="input" data-pc-alt maxlength="160" value="' + esc(s.alt) + '"><button type="button" class="btn btn-ghost btn-sm" data-pc-alt-save>Save</button></div></div></div></article>';
    }
    var long = s.type === 'textarea';
    return '<article class="pc-card pc-txt" data-key="' + k + '"><div class="pc-body"><div class="pc-top"><b>' + esc(s.label) + '</b>' + badge + '</div>' +
      (s.hint ? '<p class="muted small">' + esc(s.hint) + '</p>' : '') +
      '<div class="pc-row">' + (long ? '<textarea class="input" rows="3" maxlength="480" data-pc-text>' + esc(s.value) + '</textarea>' : '<input class="input" maxlength="140" data-pc-text value="' + esc(s.value) + '">') +
      '<div class="pc-stack"><button type="button" class="btn btn-solid btn-sm" data-pc-save>Save</button>' + (s.changed ? '<button type="button" class="btn btn-ghost btn-sm" data-pc-reset>Reset</button>' : '') + '</div></div></div></article>';
  }
  async function renderPageContent() {
    crumb.textContent = 'Page content';
    var d = await api('/api/staff/page-content');
    var slots = d.slots;
    if (!d.pages.some(function (p) { return p.id === pcTab; })) pcTab = d.pages[0].id;
    function draw() {
      var page = d.pages.find(function (p) { return p.id === pcTab; });
      var mine = slots.filter(function (s) { return s.page === pcTab; });
      var groups = [];
      mine.forEach(function (s) { var g = groups.find(function (x) { return x.name === s.group; }); if (!g) groups.push(g = { name: s.group, items: [] }); g.items.push(s); });
      var changedCount = function (id) { return slots.filter(function (s) { return s.page === id && s.changed; }).length; };
      setView(head('Website', 'Page content', 'Change the photos and wording on the Studio, About and Services pages. Anything you do not touch keeps its original look. Changes show on the website straight away.') +
        '<div class="pc-tabs" role="tablist">' + d.pages.map(function (p) {
          var n = changedCount(p.id);
          return '<button type="button" role="tab" class="pc-tab' + (p.id === pcTab ? ' on' : '') + '" data-tab="' + esc(p.id) + '" aria-selected="' + (p.id === pcTab) + '">' + esc(p.label) + (n ? ' <i>' + n + '</i>' : '') + '</button>';
        }).join('') + '</div>' +
        '<div class="dt-tools"><span class="muted">' + mine.length + ' items on this page. Photos are shrunk by itself to fit.</span>' + (page.url ? '<a class="btn btn-ghost btn-sm" href="/' + esc(page.url) + '" target="_blank" rel="noopener">Open this page</a>' : '') + '</div>' +
        (pcTab === 'services' ? '<section class="box pc-note"><b>Looking for the service photos?</b><p class="muted">The photo and text of each service (Photography, Video, Drone and the rest) are changed in <a href="#services">Services</a>. The photos in the Studio gallery are changed in <a href="#works">Selected work</a>.</p></section>' : '') +
        (pcTab === 'studio' ? '<section class="box pc-note"><b>Looking for the studio gallery?</b><p class="muted">The “Recent work” photos on the Studio page come from <a href="#works">Selected work</a>. The five service cards use the photos set in <a href="#services">Services</a>.</p></section>' : '') +
        groups.map(function (g) {
          return '<section class="pc-group"><h2 class="pc-gh">' + esc(g.name) + '</h2><div class="pc-grid">' + g.items.map(pcCard).join('') + '</div></section>';
        }).join(''));
      bind();
    }
    function update(slot) {
      var i = slots.findIndex(function (x) { return x.key === slot.key; });
      slots[i] = slot;
      draw();
    }
    function bind() {
      view.querySelectorAll('.pc-tab').forEach(function (b) { b.addEventListener('click', function () { pcTab = b.getAttribute('data-tab'); draw(); window.scrollTo(0, 0); }); });
      view.querySelectorAll('.pc-card').forEach(function (card) {
        var key = card.getAttribute('data-key'), enc = encodeURIComponent(key);
        var slot = slots.find(function (x) { return x.key === key; });
        function busy(on) { card.classList.toggle('busy', on); }
        async function run(fn, ok) {
          busy(true);
          try { var r = await fn(); toast(ok); update(r.slot); }
          catch (e) { toast(e.message, 'err'); busy(false); }
        }
        var file = card.querySelector('[data-pc-file]');
        if (file) file.addEventListener('change', async function () {
          if (!file.files[0]) return;
          busy(true);
          try {
            var data = await readPageImage(file.files[0]);
            var r = await api('/api/staff/page-content/' + enc + '/image', { method: 'POST', body: { data: data }, timeout: 40000 });
            toast('Photo changed. It is live on the website.'); update(r.slot);
          } catch (e) { toast(e.message, 'err'); busy(false); file.value = ''; }
        });
        var linkBtn = card.querySelector('[data-pc-link]');
        if (linkBtn) linkBtn.addEventListener('click', function () { var box = card.querySelector('.pc-link'); box.hidden = !box.hidden; if (!box.hidden) box.querySelector('input').focus(); });
        var urlSave = card.querySelector('[data-pc-url-save]');
        if (urlSave) urlSave.addEventListener('click', function () {
          var u = card.querySelector('[data-pc-url]').value.trim();
          if (!u) { toast('Paste the image link first.', 'err'); return; }
          run(function () { return api('/api/staff/page-content/' + enc, { method: 'PUT', body: { url: u } }); }, 'Photo changed. It is live on the website.');
        });
        var altSave = card.querySelector('[data-pc-alt-save]');
        if (altSave) altSave.addEventListener('click', function () {
          run(function () { return api('/api/staff/page-content/' + enc, { method: 'PUT', body: { alt: card.querySelector('[data-pc-alt]').value } }); }, 'Description saved.');
        });
        var save = card.querySelector('[data-pc-save]');
        if (save) {
          var field = card.querySelector('[data-pc-text]');
          save.addEventListener('click', function () { run(function () { return api('/api/staff/page-content/' + enc, { method: 'PUT', body: { text: field.value } }); }, 'Saved. It is live on the website.'); });
          if (field.tagName === 'INPUT') field.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
        }
        var reset = card.querySelector('[data-pc-reset]');
        if (reset) reset.addEventListener('click', function () {
          if (!window.confirm('Go back to the original ' + (slot.type === 'image' ? 'photo' : 'wording') + ' for “' + slot.label + '”?')) return;
          run(function () { return api('/api/staff/page-content/' + enc, { method: 'DELETE' }); }, 'Back to the original.');
        });
      });
    }
    draw();
  }

  /* ---------- Services: what we do (admin) ---------- */
  function serviceForm(item) {
    var isNew = !item, it = item || {};
    DModal.open({ size: 'lg', eyebrow: isNew ? 'New service' : 'Edit service', title: isNew ? 'Add a service' : esc(it.title), body:
      '<form class="sub-form" id="sf" novalidate>' +
        '<div class="field"><label>Service name</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><label>Short summary (shown on the homepage and services page)</label><input class="input" name="summary" maxlength="220" value="' + esc(it.summary || '') + '"></div>' +
        '<div class="field"><label>Full description (shown on the service page). Press Enter for a new paragraph. Start a line with - to make a bullet point.</label><textarea class="input" name="description" rows="6" maxlength="3000">' + esc(it.description || '') + '</textarea></div>' +
        itemImageField(it, 'Service photo', false) +
        '<p class="form-error" id="sf-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid" id="sf-go">' + (isNew ? 'Create service' : 'Save changes') + '</button></div></form>',
      onMount: function (box, inst) {
        bindImageField(box, async function () {
          if (!window.confirm('Remove this photo from the service?')) return;
          try { await api('/api/staff/services/' + encodeURIComponent(it.id) + '/image', { method: 'DELETE' }); toast('Photo removed.'); inst.close(); renderServices(); }
          catch (e) { toast(e.message, 'err'); }
        });
        box.querySelector('[data-cancel]').addEventListener('click', inst.close);
        box.querySelector('#sf').addEventListener('submit', async function (e) {
          e.preventDefault();
          var f = e.target, err = box.querySelector('#sf-err'); err.textContent = '';
          var picked = box.querySelector('#if-prev').dataset.picked;
          var body = { title: fv(f, 'title'), summary: fv(f, 'summary'), description: fv(f, 'description') };
          var go = box.querySelector('#sf-go'); go.disabled = true; go.textContent = 'Saving…';
          try {
            var saved;
            if (isNew) { if (picked) body.data = picked; saved = (await api('/api/staff/services', { method: 'POST', body: body })).service; }
            else { saved = (await api('/api/staff/services/' + encodeURIComponent(it.id), { method: 'PATCH', body: body })).service; if (picked) await saveImage('/api/staff/services/' + encodeURIComponent(it.id) + '/image', picked); }
            inst.close();
            toast(isNew ? 'Service added. It now shows on the website.' : 'Service saved.');
            renderServices();
          } catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = isNew ? 'Create service' : 'Save changes'; }
        });
      } });
  }
  async function renderServices() {
    crumb.textContent = 'Services';
    var d = await api('/api/services');
    setView(head('Website', 'Services', 'The services shown on the homepage and on the Services page. Use the arrows to change the order. Numbers follow this order.') +
      '<div class="dt-tools"><span class="muted">' + d.services.length + ' services</span><button class="btn btn-solid" type="button" id="s-new">Add service</button></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>No.</th><th>Service</th><th>Summary</th><th>Order</th><th></th></tr></thead><tbody>' +
      (d.services.length ? d.services.map(function (s, i) {
        return '<tr style="--i:' + i + '"><td><span class="sv-no">' + String(s.number).padStart(2, '0') + '</span></td>' +
          '<td><div class="thumb-cell">' + (s.image ? '<img src="' + esc(s.image) + '" alt="">' : '<span class="thumb-empty">No photo</span>') + '<div><b>' + esc(s.title) + '</b></div></div></td>' +
          '<td class="muted small">' + esc(s.summary || '') + '</td>' +
          '<td><button class="btn btn-ghost btn-sm" type="button" data-move="up" data-id="' + esc(s.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button> <button class="btn btn-ghost btn-sm" type="button" data-move="down" data-id="' + esc(s.id) + '"' + (i === d.services.length - 1 ? ' disabled' : '') + '>↓</button></td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(s.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(s.id) + '">Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No services yet.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('s-new').addEventListener('click', function () { serviceForm(null); });
    view.querySelectorAll('[data-edit]').forEach(function (b) {
      b.addEventListener('click', function () { serviceForm(d.services.find(function (s) { return s.id === b.getAttribute('data-edit'); })); });
    });
    view.querySelectorAll('[data-move]').forEach(function (b) {
      b.addEventListener('click', async function () {
        try { await api('/api/staff/services/' + encodeURIComponent(b.getAttribute('data-id')) + '/move', { method: 'POST', body: { direction: b.getAttribute('data-move') } }); renderServices(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this service from the website?')) return;
        try { await api('/api/staff/services/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); toast('Service deleted.'); renderServices(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Feedback (admin) ---------- */
  async function renderFeedback() {
    crumb.textContent = 'Feedback';
    var d = await api('/api/staff/feedback');
    var ST = [['new','New'],['reviewing','Reviewing'],['planned','Planned'],['done','Done'],['declined','Declined']];
    setView(head('Audience', 'Feedback and suggestions', 'Ideas and problems sent from the website. Set a status and a note for each one.') +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>From</th><th>Message</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>' +
      (d.feedback.length ? d.feedback.map(function (f, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(f.id) + '"><td><b>' + esc(f.name) + '</b><div class="muted small">' + esc(f.email || 'no email') + '</div><div class="muted small">' + esc(fmt(f.createdAt)) + '</div></td>' +
          '<td style="max-width:360px"><span class="gpill none">' + esc(f.category) + '</span><p class="mk-work">' + esc(f.message) + '</p></td>' +
          '<td><select class="input" data-status>' + ST.map(function (s) { return '<option value="' + s[0] + '"' + (s[0] === f.status ? ' selected' : '') + '>' + s[1] + '</option>'; }).join('') + '</select></td>' +
          '<td><input class="input" data-note maxlength="500" value="' + esc(f.note || '') + '"></td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-save>Save</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No feedback yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-save]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var row = b.closest('tr');
        try {
          await api('/api/staff/feedback/' + encodeURIComponent(row.getAttribute('data-id')), { method: 'PATCH', body: { status: row.querySelector('[data-status]').value, note: row.querySelector('[data-note]').value } });
          toast('Saved.');
        } catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Instructor applications (admin) ---------- */
  async function renderApplications() {
    crumb.textContent = 'Instructor applications';
    var d = await api('/api/staff/applications');
    var ST = [['new','New'],['under_review','Under review'],['approved','Approved'],['declined','Declined']];
    setView(head('Team', 'Instructor applications', 'Review each applicant before anything is published. Agree payment and revenue terms in writing before approving.') +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Applicant</th><th>Expertise and course</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>' +
      (d.applications.length ? d.applications.map(function (a, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(a.id) + '"><td><b>' + esc(a.fullName) + '</b><div class="muted small">' + esc(a.email) + (a.phone ? ' · ' + esc(a.phone) : '') + '</div><div class="muted small">' + esc(fmt(a.createdAt)) + '</div></td>' +
          '<td><b>' + esc(a.expertise) + '</b><div class="muted small">Course: ' + esc(a.proposedCourse) + '</div>' + (a.portfolio ? '<a class="mk-link" href="' + esc(a.portfolio) + '" target="_blank" rel="noopener">Portfolio ↗</a>' : '') + '</td>' +
          '<td><select class="input" data-status>' + ST.map(function (s) { return '<option value="' + s[0] + '"' + (s[0] === a.status ? ' selected' : '') + '>' + s[1] + '</option>'; }).join('') + '</select></td>' +
          '<td><input class="input" data-note maxlength="800" value="' + esc(a.note || '') + '"></td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-view-app>Details</button> <button class="btn btn-solid btn-sm" type="button" data-save>Save</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No applications yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-view-app]').forEach(function (b) {
      b.addEventListener('click', function () {
        var a = d.applications.find(function (x) { return x.id === b.closest('tr').getAttribute('data-id'); });
        DModal.open({ size: 'md', eyebrow: 'Application', title: esc(a.fullName), body:
          '<dl class="course-facts"><div><dt>Email</dt><dd>' + esc(a.email) + '</dd></div><div><dt>Phone</dt><dd>' + esc(a.phone || '—') + '</dd></div>' +
          '<div><dt>Expertise</dt><dd>' + esc(a.expertise) + '</dd></div><div><dt>Course</dt><dd>' + esc(a.proposedCourse) + '</dd></div>' +
          '<div><dt>Availability</dt><dd>' + esc(a.availability || '—') + '</dd></div><div><dt>Portfolio</dt><dd>' + esc(a.portfolio || '—') + '</dd></div></dl>' +
          '<p class="form-label">Experience</p><p class="res-fb">' + esc(a.experience || '—') + '</p>' });
      });
    });
    view.querySelectorAll('[data-save]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var row = b.closest('tr');
        try {
          await api('/api/staff/applications/' + encodeURIComponent(row.getAttribute('data-id')), { method: 'PATCH', body: { status: row.querySelector('[data-status]').value, note: row.querySelector('[data-note]').value } });
          toast('Saved.');
        } catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Webinars (admin) ---------- */
  function webinarForm(w) {
    var isNew = !w, it = w || {};
    var local = it.startsAt ? new Date(it.startsAt).toISOString().slice(0, 16) : '';
    DModal.open({ size: 'md', eyebrow: isNew ? 'New webinar' : 'Edit webinar', title: isNew ? 'Schedule a free webinar' : esc(it.title), body:
      '<form class="sub-form" id="wbf" novalidate>' +
        '<div class="field"><label>Title</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><img class="admin-bundle-preview" id="bundle-cover-preview" alt="Bundle cover preview" style="' + (it.image ? '' : 'display:none;') + '" src="' + esc(it.image || '') + '"></div>' +
        '<div class="field"><label>Description</label><textarea class="input" name="description" rows="3" maxlength="1500">' + esc(it.description || '') + '</textarea></div>' +
        '<div class="grid-2"><div class="field"><label>Date and time</label><input class="input" type="datetime-local" name="startsAt" required value="' + esc(local) + '"></div>' +
        '<div class="field"><label>Instructor</label><input class="input" name="instructor" maxlength="120" value="' + esc(it.instructor || '') + '"></div></div>' +
        '<div class="grid-3"><div class="field"><label>Duration (minutes)</label><input class="input" type="number" name="durationMinutes" min="10" max="480" value="' + esc(it.durationMinutes || 60) + '"></div>' +
        '<div class="field"><label>Seats (empty = no limit)</label><input class="input" type="number" name="capacity" min="1" value="' + esc(it.capacity || '') + '"></div>' +
        '<div class="field"><label>Join link</label><input class="input" name="link" maxlength="300" placeholder="https://" value="' + esc(it.link || '') + '"></div></div>' +
        '<p class="form-error" id="wbf-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">' + (isNew ? 'Schedule webinar' : 'Save changes') + '</button></div></form>',
      onMount: function (box, inst) {
        box.querySelector('[data-cancel]').addEventListener('click', inst.close);
        box.querySelector('#wbf').addEventListener('submit', async function (e) {
          e.preventDefault();
          var f = e.target, err = box.querySelector('#wbf-err'); err.textContent = '';
          var body = { title: fv(f, 'title'), description: fv(f, 'description'), instructor: fv(f, 'instructor'), durationMinutes: fv(f, 'durationMinutes'),
            capacity: fv(f, 'capacity'), link: fv(f, 'link'), startsAt: fv(f, 'startsAt') ? new Date(fv(f, 'startsAt')).toISOString() : '' };
          try {
            await api(isNew ? '/api/staff/webinars' : '/api/staff/webinars/' + encodeURIComponent(it.id), { method: isNew ? 'POST' : 'PATCH', body: body });
            inst.close(); toast(isNew ? 'Webinar scheduled.' : 'Webinar saved.'); renderWebinars();
          } catch (ex) { err.textContent = ex.message; }
        });
      } });
  }
  async function renderWebinars() {
    crumb.textContent = 'Free webinars';
    var d = await api('/api/staff/webinars');
    setView(head('Academy', 'Free webinars', 'Free live introductions. Registrations are listed for each webinar.') +
      '<div class="dt-tools"><span class="muted">' + d.webinars.length + ' webinars</span><button class="btn btn-solid" type="button" id="wb-new">Schedule webinar</button></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Webinar</th><th>When</th><th>Registered</th><th></th></tr></thead><tbody>' +
      (d.webinars.length ? d.webinars.map(function (w, i) {
        return '<tr style="--i:' + i + '"><td><b>' + esc(w.title) + '</b><div class="muted small">' + esc(w.instructor || '') + '</div></td>' +
          '<td>' + esc(new Date(w.startsAt).toLocaleString('en-GB')) + (w.past ? ' <span class="gpill none">past</span>' : '') + '</td>' +
          '<td>' + w.registered + (w.capacity ? ' of ' + w.capacity : '') + '</td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-reg="' + esc(w.id) + '">Registrants</button> <button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(w.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(w.id) + '">Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">No webinars yet.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('wb-new').addEventListener('click', function () { webinarForm(null); });
    view.querySelectorAll('[data-edit]').forEach(function (b) { b.addEventListener('click', function () { webinarForm(d.webinars.find(function (w) { return w.id === b.getAttribute('data-edit'); })); }); });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this webinar and its registrations?')) return;
        try { await api('/api/staff/webinars/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); toast('Deleted.'); renderWebinars(); } catch (e) { toast(e.message, 'err'); }
      });
    });
    view.querySelectorAll('[data-reg]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var r = await api('/api/staff/webinars/' + encodeURIComponent(b.getAttribute('data-reg')) + '/registrants');
        DModal.open({ size: 'md', eyebrow: 'Registrants', title: r.registrants.length + ' registered', body:
          (r.registrants.length ? '<div class="dt-wrap"><table class="dt"><thead><tr><th>Name</th><th>Email</th><th>Registered</th></tr></thead><tbody>' +
            r.registrants.map(function (x) { return '<tr><td>' + esc(x.name) + '</td><td>' + esc(x.email) + '</td><td>' + esc(fmt(x.createdAt)) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<p class="muted">No one has registered yet.</p>') });
      });
    });
  }

  /* ---------- Course reviews (admin) ---------- */
  async function renderReviews() {
    crumb.textContent = 'Course reviews';
    var d = await api('/api/staff/reviews');
    setView(head('Academy', 'Course reviews', 'Approve reviews before they appear on the academy page. Rejected reviews are not shown.') +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Course</th><th>Student</th><th>Rating</th><th>Review</th><th>Status</th><th></th></tr></thead><tbody>' +
      (d.reviews.length ? d.reviews.map(function (r, i) {
        var pill = r.status === 'approved' ? 'pass' : r.status === 'rejected' ? 'fail' : 'none';
        return '<tr style="--i:' + i + '" data-id="' + esc(r.id) + '"><td>' + esc(r.courseTitle) + '</td><td>' + esc(r.name) + '<div class="muted small">' + esc(fmt(r.createdAt)) + '</div></td>' +
          '<td><b>' + r.rating + '</b> / 5</td><td style="max-width:320px"><p class="mk-work">' + esc(r.text) + '</p></td>' +
          '<td><span class="gpill ' + pill + '">' + esc(r.status) + '</span></td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-set="approved">Approve</button> <button class="btn btn-ghost btn-sm" type="button" data-set="rejected">Reject</button> <button class="btn btn-ghost btn-sm" type="button" data-del-rv>Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">No reviews yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-set]').forEach(function (b) {
      b.addEventListener('click', async function () {
        try { await api('/api/staff/reviews/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')), { method: 'PATCH', body: { status: b.getAttribute('data-set') } }); renderReviews(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
    view.querySelectorAll('[data-del-rv]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this review?')) return;
        try { await api('/api/staff/reviews/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')), { method: 'DELETE' }); renderReviews(); } catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Certificates (admin) ---------- */
  function askDecline(req, done) {
    DModal.open({ size: 'sm', eyebrow: 'Decline certificate', title: esc(req.student), body:
      '<form class="sub-form" id="dcf"><p class="muted small">' + esc(req.course) + '</p>' +
      '<div class="field"><label for="dc-reason">Tell the student briefly why it was declined</label><textarea class="input" id="dc-reason" name="reason" rows="4" maxlength="400" required></textarea></div>' +
      '<p class="form-error" id="dcf-err" role="alert"></p><div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">Decline</button></div></form>',
      onMount: function (box, inst) {
        box.querySelector('[data-cancel]').addEventListener('click', inst.close);
        box.querySelector('#dcf').addEventListener('submit', async function (e) {
          e.preventDefault();
          var reason = fv(e.target, 'reason');
          if (reason.length < 5) { box.querySelector('#dcf-err').textContent = 'Please write a short reason (at least 5 characters).'; return; }
          try { await api('/api/staff/cert-requests/' + encodeURIComponent(req.id) + '/decline', { method: 'POST', body: { reason: reason } }); inst.close(); toast('Request declined. The student has been told why.'); done(); }
          catch (ex) { box.querySelector('#dcf-err').textContent = ex.message; }
        });
      } });
  }
  async function renderCertificates() {
    crumb.textContent = 'Certificates';
    var q = (await api('/api/staff/cert-requests')).requests, d = await api('/api/staff/certificates');
    var pending = q.filter(function (r) { return r.status === 'requested'; });
    setView(head('Academy', 'Certificates', 'Certificates are issued only when you approve a student\'s request.') +
      '<section class="box"><p class="eyebrow">Waiting for approval (' + pending.length + ')</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Course</th><th>Requested</th><th></th></tr></thead><tbody>' +
      (pending.length ? pending.map(function (r, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(r.id) + '"><td><b>' + esc(r.student) + '</b><div class="muted small">' + esc(r.email) + '</div></td><td>' + esc(r.course) + '</td><td>' + esc(fmt(r.createdAt)) + '</td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-cert="approve">Approve and issue</button> <button class="btn btn-ghost btn-sm" type="button" data-cert="decline">Decline</button></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">No requests waiting. New requests appear here.</td></tr>') + '</tbody></table></div></section>' +
      '<section class="box" style="margin-top:16px"><p class="eyebrow">Issued certificates</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Course</th><th>Issued</th><th>Code</th><th></th></tr></thead><tbody>' +
      (d.certificates.length ? d.certificates.map(function (c, i) {
        return '<tr style="--i:' + i + '"><td><b>' + esc(c.studentName) + '</b></td><td>' + esc(c.courseTitle) + '</td><td>' + esc(fmt(c.issuedAt)) + '</td><td><b>' + esc(c.code) + '</b></td>' +
          '<td class="dt-act"><a class="btn btn-ghost btn-sm" href="/certificate?code=' + encodeURIComponent(c.code) + '" target="_blank" rel="noopener">Verify</a></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No certificates issued yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-cert]').forEach(function (b) {
      var row = b.closest('tr'), id = row.getAttribute('data-id');
      var req = pending.find(function (r) { return r.id === id; });
      b.addEventListener('click', function () {
        if (b.getAttribute('data-cert') === 'decline') return askDecline(req, renderCertificates);
        b.disabled = true;
        api('/api/staff/cert-requests/' + encodeURIComponent(id) + '/approve', { method: 'POST', body: {} })
          .then(function () { toast('Certificate issued. The student can now download it.'); renderCertificates(); })
          .catch(function (e) { toast(e.message, 'err'); b.disabled = false; });
      });
    });
  }

  /* ---------- Transfer approvals (admin): check each receipt, then approve or reject ---------- */
  var TSTAT = { awaiting_transfer: 'Awaiting transfer', awaiting_proof: 'Transfer confirmed, no receipt yet', proof_uploaded: 'Waiting for your approval', rejected: 'Rejected', approved: 'Approved' };
  var tFilter = 'proof_uploaded';
  async function renderTransfers() {
    crumb.textContent = 'Payment approvals';
    var d = await api('/api/staff/orders' + (tFilter ? '?status=' + tFilter : ''));
    var tabs = [['proof_uploaded', 'Waiting for approval'], ['awaiting_proof', 'Transfer made, no receipt'], ['awaiting_transfer', 'Not paid yet'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']];
    setView(head('Money in', 'Payment approvals', 'Check each bank transfer receipt. Approve it to open the course for the student straight away.') +
      '<div class="tr-tabs">' + tabs.map(function (t) { return '<button type="button" class="tr-tab' + (tFilter === t[0] ? ' on' : '') + '" data-tf="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt tr-table"><thead><tr><th>Student</th><th>For</th><th>Amount</th><th>Reference</th><th>Status</th><th>Receipt</th><th></th></tr></thead><tbody>' +
      (d.orders.length ? d.orders.map(function (o, i) {
        var act = o.status === 'proof_uploaded' ? '<button class="btn btn-solid btn-sm" type="button" data-ap="approve">Approve</button> <button class="btn btn-ghost btn-sm" type="button" data-ap="reject">Reject</button>' : '';
        var rc = o.hasProof ? '<button class="btn btn-ghost btn-sm" type="button" data-rc="' + esc(o.id) + '">View receipt</button>' : '<span class="muted small">None</span>';
        return '<tr style="--i:' + i + '" data-id="' + esc(o.id) + '"><td><b>' + esc(o.student) + '</b><div class="muted small">' + esc(o.email) + '</div></td><td>' + esc(o.item) + '<div class="muted small">' + esc(o.kind) + '</div></td>' +
          '<td><b>' + naira(o.amount) + '</b></td><td><code>' + esc(o.reference) + '</code></td>' +
          '<td><span class="gpill ' + (o.status === 'approved' ? 'pass' : o.status === 'rejected' ? 'fail' : 'none') + '">' + esc(TSTAT[o.status] || o.status) + '</span></td>' +
          '<td>' + rc + '</td><td class="dt-act">' + act + '</td></tr>';
      }).join('') : '<tr><td colspan="7" class="muted">Nothing here right now.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-tf]').forEach(function (b) { b.addEventListener('click', function () { tFilter = b.getAttribute('data-tf'); renderTransfers(); }); });
    view.querySelectorAll('[data-rc]').forEach(function (b) {
      b.addEventListener('click', function () {
        var url = '/api/staff/orders/' + encodeURIComponent(b.getAttribute('data-rc')) + '/proof';
        fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.blob(); }).then(function (blob) {
          var src = URL.createObjectURL(blob), isPdf = blob.type === 'application/pdf';
          DModal.open({ size: 'lg', eyebrow: 'Receipt', title: 'Check the transfer', body:
            '<div class="rcp-view">' + (isPdf ? '<iframe src="' + src + '" title="Receipt"></iframe>' : '<img src="' + src + '" alt="Receipt">') + '</div>' +
            '<p class="muted small">Check the amount, the account it was sent to, and the date before you approve.</p>' });
        }).catch(function () { toast('Could not open the receipt.', 'err'); });
      });
    });
    view.querySelectorAll('[data-ap]').forEach(function (b) {
      b.addEventListener('click', function () {
        var row = b.closest('tr'), id = row.getAttribute('data-id');
        if (b.getAttribute('data-ap') === 'approve') {
          b.disabled = true;
          api('/api/staff/orders/' + encodeURIComponent(id), { method: 'PATCH', body: { status: 'approved' } })
            .then(function () { toast('Approved. The student\'s course is open now.'); renderTransfers(); })
            .catch(function (e) { toast(e.message, 'err'); b.disabled = false; });
          return;
        }
        DModal.open({ size: 'sm', eyebrow: 'Reject receipt', title: 'Why is it rejected?', body:
          '<form class="sub-form" id="rj-form"><div class="field"><label for="rj-reason">Tell the student what to fix</label><textarea class="input" id="rj-reason" name="reason" rows="4" maxlength="400" required placeholder="For example: the amount is short by ₦5,000, or the receipt is blurred."></textarea></div>' +
          '<p class="form-error" id="rj-err" role="alert"></p><div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">Reject receipt</button></div></form>',
          onMount: function (box, inst) {
            box.querySelector('[data-cancel]').addEventListener('click', inst.close);
            box.querySelector('#rj-form').addEventListener('submit', async function (e) {
              e.preventDefault();
              var reason = fv(e.target, 'reason');
              if (reason.length < 5) { box.querySelector('#rj-err').textContent = 'Please write a short reason.'; return; }
              try { await api('/api/staff/orders/' + encodeURIComponent(id), { method: 'PATCH', body: { status: 'rejected', reason: reason } }); inst.close(); toast('Rejected. The student has been told what to fix.'); renderTransfers(); }
              catch (ex) { box.querySelector('#rj-err').textContent = ex.message; }
            });
          } });
      });
    });
  }

  /* ---------- Digital products (admin) ---------- */
  var PDF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 13h6M9 17h4"/></svg>';
  var UP_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V5"/><path d="M7.5 9.5L12 5l4.5 4.5"/><path d="M4 16v3a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-3"/></svg>';
  var LOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>';
  function fileSize(n) { n = Number(n) || 0; return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

  /* Sends one piece of a PDF. XMLHttpRequest is used so the progress bar moves smoothly while the bytes travel. */
  function sendPdfPart(url, blob, onBytes) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url); x.withCredentials = true; x.timeout = 120000;
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = function (e) { if (e.lengthComputable && onBytes) onBytes(e.loaded); };
      x.onload = function () {
        var data = {}; try { data = JSON.parse(x.responseText); } catch (e) { /* not JSON */ }
        if (x.status === 401) { location.replace('/staff-login'); return reject(new Error('Please log in.')); }
        if (x.status >= 200 && x.status < 300) return resolve(data);
        var er = new Error(data.error || (x.status === 413 ? 'The upload was too large for the server.' : 'The upload failed (code ' + x.status + ').'));
        er.final = x.status >= 400 && x.status < 500 && x.status !== 408 && x.status !== 429;
        reject(er);
      };
      x.onerror = function () { reject(new Error('The connection dropped during the upload.')); };
      x.ontimeout = function () { reject(new Error('The upload timed out. Check your connection and try again.')); };
      x.send(blob);
    });
  }
  async function uploadPdf(productId, file, partBytes, onProgress) {
    var total = Math.max(1, Math.ceil(file.size / partBytes));
    var rnd = new Uint8Array(12); (window.crypto || window.msCrypto).getRandomValues(rnd);
    var uploadId = Array.prototype.map.call(rnd, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    var out = null;
    for (var i = 0; i < total; i++) {
      var blob = file.slice(i * partBytes, Math.min(file.size, (i + 1) * partBytes));
      var url = '/api/staff/digital-files/' + encodeURIComponent(productId) + '/chunk?upload=' + uploadId + '&index=' + i + '&total=' + total + '&name=' + encodeURIComponent(file.name);
      for (var attempt = 0; ; attempt++) {
        try {
          out = await sendPdfPart(url, blob, function (loaded) { onProgress(Math.min(1, (i * partBytes + loaded) / file.size)); });
          break;
        } catch (e) {
          if (e.final || attempt >= 2) throw e;
          await new Promise(function (r) { setTimeout(r, 900 * (attempt + 1)); });
        }
      }
      onProgress(Math.min(1, ((i + 1) * partBytes) / file.size));
    }
    return out;
  }

  function digitalForm(p, meta) {
    meta = meta || {};
    var isNew = !p, it = p || {};
    var maxMb = meta.maxPdfMb || 25, partBytes = meta.partBytes || 3 * 1024 * 1024;
    var st = { id: isNew ? null : it.id, picked: null, existing: it.hasFile ? { name: it.fileName, size: it.fileSize, at: it.fileUploadedAt } : null, legacy: !!it.legacyLink, busy: false, pct: 0, removed: false };
    DModal.open({ size: 'lg', eyebrow: isNew ? 'New digital product' : 'Edit product', title: isNew ? 'Add an eBook or digital product' : esc(it.title), body:
      '<form class="sub-form" id="dpf" novalidate>' +
        '<div class="grid-2"><div class="field"><label>Title</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><label>Author</label><input class="input" name="author" maxlength="120" value="' + esc(it.author || 'DEBONE') + '"></div></div>' +
        '<div class="field"><label>Description</label><textarea class="input" name="description" rows="3" maxlength="2000">' + esc(it.description || '') + '</textarea></div>' +
        '<div class="grid-3"><div class="field"><label>Category</label><input class="input" name="category" maxlength="60" value="' + esc(it.category || '') + '" placeholder="eBook, Prompt pack, Template"></div>' +
        '<div class="field"><label>Price in naira (0 = free)</label><input class="input" type="number" name="price" min="0" value="' + (it.price == null ? 0 : it.price) + '"></div>' +
        '<div class="field"><label>Pages</label><input class="input" type="number" name="pages" min="1" value="' + (it.pages || '') + '"></div></div>' +
        '<div class="grid-2"><div class="field"><label>Formats</label><input class="input" name="formats" maxlength="60" value="' + esc(it.formats || 'PDF') + '"></div>' +
        '<div class="field"><label>Active (visible in the store)</label><select class="input" name="active"><option value="true"' + (it.active !== false ? ' selected' : '') + '>Yes</option><option value="false"' + (it.active === false ? ' selected' : '') + '>No</option></select></div></div>' +
        '<div class="field pdf-field"><label>Product PDF <span class="pdf-private">' + LOCK_ICON + 'Private</span></label>' +
          '<div class="pdf-box" id="pdf-box"></div>' +
          '<input type="file" id="pdf-input" accept="application/pdf,.pdf" hidden>' +
          '<p class="muted small">PDF only, up to ' + maxMb + ' MB. The file is kept privately on the DEBONE server. Students download it from their dashboard, so there is no link to share.</p></div>' +
        '<div class="field"><label>Preview link (optional, for the free preview pages)</label><input class="input" name="previewUrl" maxlength="500" placeholder="https://" value="' + esc(it.previewUrl || '') + '"></div>' +
        '<div class="field"><label>Table of contents (one line per chapter)</label><textarea class="input" name="toc" rows="4" maxlength="4000">' + esc((it.toc || []).join('\n')) + '</textarea></div>' +
        itemImageField(it, 'Cover image', false) +
        '<p class="form-error" id="dpf-err" role="alert"></p>' +
        '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid" id="dpf-go">' + (isNew ? 'Add product' : 'Save changes') + '</button></div></form>',
      onMount: function (box, inst) {
        bindImageField(box, null);
        var pdfBox = box.querySelector('#pdf-box'), pdfInput = box.querySelector('#pdf-input'), err = box.querySelector('#dpf-err'), go = box.querySelector('#dpf-go');
        var touched = false;   // something was saved, so the list behind the dialog must refresh when it closes
        function paintPdf() {
          var h;
          if (st.busy) {
            var pct = Math.round(st.pct * 100);
            h = '<div class="pdf-row is-busy"><span class="pdf-ico">' + PDF_ICON + '</span><div class="pdf-meta"><b>' + esc(st.picked.name) + '</b><span>' + (pct >= 100 ? 'Finishing up…' : 'Uploading ' + pct + '%') + '</span>' +
              '<div class="pdf-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div></div></div>';
          } else if (st.picked) {
            h = '<div class="pdf-row is-picked"><span class="pdf-ico">' + PDF_ICON + '</span><div class="pdf-meta"><b>' + esc(st.picked.name) + '</b><span>' + fileSize(st.picked.size) + ' · uploads when you save</span></div>' +
              '<div class="pdf-act"><button type="button" class="btn btn-ghost btn-sm" data-pdf-pick>Change</button><button type="button" class="pdf-x" data-pdf-clear aria-label="Do not upload this file">&times;</button></div></div>';
          } else if (st.existing && !st.removed) {
            h = '<div class="pdf-row is-ok"><span class="pdf-ico">' + PDF_ICON + '</span><div class="pdf-meta"><b>' + esc(st.existing.name) + '</b><span>' + fileSize(st.existing.size) + (st.existing.at ? ' · uploaded ' + esc(fmt(st.existing.at)) : '') + '</span></div>' +
              '<div class="pdf-act"><button type="button" class="btn btn-ghost btn-sm" data-pdf-pick>Replace PDF</button><button type="button" class="btn btn-ghost btn-sm pdf-rm" data-pdf-remove>Remove</button></div></div>';
          } else {
            h = (st.legacy ? '<p class="pdf-warn">This product still uses an old outside link. Upload the PDF to move it onto the DEBONE server.</p>' : '') +
              '<button type="button" class="pdf-drop" data-pdf-pick><span class="pdf-up">' + UP_ICON + '</span><b>Choose the PDF</b><span>or drag and drop it here</span></button>';
          }
          pdfBox.innerHTML = h;
        }
        function takeFile(f) {
          err.textContent = '';
          if (!f) return;
          if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { err.textContent = 'Please choose a PDF file.'; return; }
          if (f.size > maxMb * 1048576) { err.textContent = 'That PDF is ' + fileSize(f.size) + '. The limit is ' + maxMb + ' MB. Please compress it and try again.'; return; }
          if (f.size < 100) { err.textContent = 'That file looks empty.'; return; }
          st.picked = f; paintPdf();
        }
        paintPdf();
        pdfBox.addEventListener('click', async function (e) {
          if (st.busy) return;
          if (e.target.closest('[data-pdf-pick]')) { pdfInput.click(); return; }
          if (e.target.closest('[data-pdf-clear]')) { st.picked = null; paintPdf(); return; }
          if (e.target.closest('[data-pdf-remove]')) {
            if (!window.confirm('Remove the uploaded PDF? Buyers will not be able to download it until you upload a new one.')) return;
            try { await api('/api/staff/products/digital/' + encodeURIComponent(st.id) + '/file', { method: 'DELETE' }); st.existing = null; st.legacy = false; touched = true; paintPdf(); toast('PDF removed.'); }
            catch (ex) { err.textContent = ex.message; }
          }
        });
        pdfInput.addEventListener('change', function () { takeFile(pdfInput.files[0]); pdfInput.value = ''; });
        ['dragenter', 'dragover'].forEach(function (n) { pdfBox.addEventListener(n, function (e) { e.preventDefault(); if (!st.busy) pdfBox.classList.add('drag'); }); });
        ['dragleave', 'drop'].forEach(function (n) { pdfBox.addEventListener(n, function (e) { e.preventDefault(); pdfBox.classList.remove('drag'); }); });
        pdfBox.addEventListener('drop', function (e) { if (!st.busy && e.dataTransfer && e.dataTransfer.files[0]) takeFile(e.dataTransfer.files[0]); });

        box.querySelector('[data-cancel]').addEventListener('click', function () { if (st.busy) return; inst.close(); if (touched) renderDigital(); });
        box.querySelector('#dpf').addEventListener('submit', async function (e) {
          e.preventDefault();
          if (st.busy) return;
          var f = e.target; err.textContent = '';
          var body = {}; ['title','author','description','category','price','pages','formats','previewUrl','toc','active'].forEach(function (k) { body[k] = fv(f, k); });
          var picked = box.querySelector('#if-prev').dataset.picked; if (picked) body.data = picked;
          var label = go.textContent; go.disabled = true; go.textContent = 'Saving…';
          try {
            if (!st.id) { var made = await api('/api/staff/products/digital', { method: 'POST', body: body }); st.id = made.id; touched = true; }
            else { await api('/api/staff/products/digital/' + encodeURIComponent(st.id), { method: 'PATCH', body: body }); touched = true; }
            if (st.picked) {
              st.busy = true; st.pct = 0; paintPdf(); go.textContent = 'Uploading PDF…';
              var up = await uploadPdf(st.id, st.picked, partBytes, function (v) {
                st.pct = v; var bar = pdfBox.querySelector('.pdf-bar i'); if (bar) bar.style.width = Math.round(v * 100) + '%';
                var s = pdfBox.querySelector('.pdf-meta > span'); if (s) s.textContent = v >= 1 ? 'Finishing up…' : 'Uploading ' + Math.round(v * 100) + '%';
              });
              st.busy = false;
              var pr = up && up.product; st.existing = pr ? { name: pr.fileName, size: pr.fileSize, at: pr.fileUploadedAt } : { name: st.picked.name, size: st.picked.size, at: null };
              st.picked = null; st.legacy = false; st.removed = false;
            }
            inst.close(); toast(isNew ? 'Product added.' : 'Product saved.'); renderDigital();
          } catch (ex) {
            st.busy = false; paintPdf();
            err.textContent = st.id && st.picked ? 'The product was saved, but the PDF did not upload: ' + ex.message + ' Press the button to try the upload again.' : ex.message;
            go.disabled = false; go.textContent = st.id && st.picked ? 'Retry PDF upload' : label;
          }
        });
      } });
  }
  async function renderDigital() {
    crumb.textContent = 'Digital products';
    var d = await api('/api/staff/products');
    setView(head('Digital Store', 'Digital products', 'eBooks, prompt packs, templates and guides. Buyers download them after payment.') +
      '<div class="dt-tools"><span class="muted">' + d.products.length + ' products</span><button class="btn btn-solid" type="button" id="dp-new">Add product</button></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Product</th><th>Price</th><th>PDF</th><th>Sales</th><th>Status</th><th></th></tr></thead><tbody>' +
      (d.products.length ? d.products.map(function (p, i) {
        var filePill = p.hasFile ? '<span class="gpill pass" title="' + esc(p.fileName) + ' · ' + fileSize(p.fileSize) + '">Uploaded</span>' : p.legacyLink ? '<span class="gpill none" title="Upload the PDF to move this file onto the DEBONE server">Old link</span>' : '<span class="gpill fail">No PDF</span>';
        return '<tr style="--i:' + i + '"><td><div class="thumb-cell">' + (p.image ? '<img src="' + esc(p.image) + '" alt="">' : '<span class="thumb-empty">No cover</span>') + '<div><b>' + esc(p.title) + '</b><p class="muted small">' + esc(p.author || '') + '</p></div></div></td>' +
          '<td>' + (p.price ? naira(p.price) : 'Free') + '</td><td>' + filePill + '</td><td>' + p.sales + '</td>' +
          '<td><span class="gpill ' + (p.active ? 'pass' : 'none') + '">' + (p.active ? 'Live' : 'Hidden') + '</span></td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(p.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(p.id) + '">Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">No digital products yet.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('dp-new').addEventListener('click', function () { digitalForm(null, d); });
    view.querySelectorAll('[data-edit]').forEach(function (b) { b.addEventListener('click', function () { digitalForm(d.products.find(function (p) { return p.id === b.getAttribute('data-edit'); }), d); }); });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        if (!window.confirm('Delete this product and its uploaded PDF? Buyers will no longer be able to download it.')) return;
        try { await api('/api/staff/products/digital/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); toast('Deleted.'); renderDigital(); } catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Bundles (admin) ---------- */
  /* Shrinks a chosen picture to a 16:9 JPEG under about 300 KB so it uploads quickly */
  function bundlePicture(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return reject(new Error('Please choose a JPG, PNG or WebP picture.'));
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var W = 1200, H = 675, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        var ctx = cv.getContext('2d'), sc = Math.max(W / img.width, H / img.height), w = img.width * sc, h = img.height * sc;
        ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H); ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
        URL.revokeObjectURL(url);
        var q = 0.85;
        (function tryQ() { var out = cv.toDataURL('image/jpeg', q); if (out.length * 0.75 > 330 * 1024 && q > 0.4) { q -= 0.1; return tryQ(); } resolve(out); })();
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That picture could not be opened.')); };
      img.src = url;
    });
  }
  async function renderBundles() {
    crumb.textContent = 'Course bundles';
    var d = await api('/api/staff/bundles'), courses = (await api('/api/courses')).courses;
    function form(b) {
      var isNew = !b, it = b || { courseIds: [] }, picked = null, removed = false;
      DModal.open({ size: 'lg', eyebrow: isNew ? 'New bundle' : 'Edit bundle', title: isNew ? 'Create a bundle' : esc(it.title), body:
        '<form class="sub-form" id="bdf">' +
        '<div class="field"><label>Bundle picture</label><div class="bx-up" id="bx-up"><div class="bx-prev" id="bx-prev">' + (it.hasImage ? '<img src="/api/bundles/' + esc(it.id) + '/image?v=' + it.imageV + '" alt="">' : '<span>No picture yet</span>') + '</div>' +
          '<div class="bx-upact"><label class="btn btn-ghost btn-sm" for="bx-file">Upload picture</label><input type="file" id="bx-file" accept="image/png,image/jpeg,image/webp" hidden>' +
          '<button type="button" class="btn btn-ghost btn-sm" id="bx-rm"' + (it.hasImage ? '' : ' hidden') + '>Remove</button><small class="muted">JPG, PNG or WebP. It is cropped to 16:9 and compressed for you.</small></div></div></div>' +
        '<div class="field"><label>Bundle title</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><label>Description</label><textarea class="input" name="description" rows="3" maxlength="1000">' + esc(it.description || '') + '</textarea></div>' +
        '<div class="field"><label>Sale status</label><div class="bd-seg" role="radiogroup" aria-label="Sale status">' +
          '<label class="bd-segopt"><input type="radio" name="comingSoon" value="false"' + (it.comingSoon ? '' : ' checked') + '><span><b>Open for sale</b><small>Students can pay for it now.</small></span></label>' +
          '<label class="bd-segopt soon"><input type="radio" name="comingSoon" value="true"' + (it.comingSoon ? ' checked' : '') + '><span><b>Coming soon</b><small>Shows a “Join waiting list” button instead of Buy.</small></span></label></div></div>' +
        '<div class="field"><label>Courses in the bundle <em class="bd-count" id="bd-count"></em></label><div class="bd-pick">' + courses.map(function (c) {
          var chk = it.courseIds.indexOf(c.id) !== -1;
          return '<label class="bd-opt' + (chk ? ' on' : '') + '"><input type="checkbox" name="courseIds" value="' + esc(c.id) + '"' + (chk ? ' checked' : '') + '><span class="bd-tick" aria-hidden="true"></span>' +
            '<span class="bd-main"><b>' + esc(c.title) + '</b><small>' + (c.comingSoon ? '<i class="bd-soon">Coming soon</i> ' : '') + (c.startDate ? 'Starts ' + esc(c.startDate) : 'Start date not set') + '</small></span>' +
            '<span class="bd-pr">' + (c.price ? naira(c.price) : 'Free') + '</span></label>';
        }).join('') + '</div><small class="hint">Choose two or more. Coming-soon courses can only go in a bundle that is also set to Coming soon.</small></div>' +
        '<div class="bd-pricing"><div class="bd-pricing-h"><b>Pricing</b><span>The price students pay, and an optional higher “normal price” shown crossed out beside it.</span></div>' +
        '<div class="grid-2"><div class="field"><label>Bundle price (NGN)</label><input class="input" type="number" name="price" min="1" required value="' + (it.price || '') + '" placeholder="e.g. 50000"><small class="hint" id="bx-save"></small></div>' +
        '<div class="field"><label>Visible on the website</label><select class="input" name="active"><option value="true"' + (it.active !== false ? ' selected' : '') + '>Yes</option><option value="false"' + (it.active === false ? ' selected' : '') + '>No, keep it hidden</option></select></div></div>' +
        offerFields(it.originalPrice, it.offerEnds) + '</div>' +
        '<p class="form-error" id="bdf-err" role="alert"></p><div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">' + (isNew ? 'Create bundle' : 'Save changes') + '</button></div></form>',
        onMount: function (box, inst) {
          var f = box.querySelector('#bdf'), prev = box.querySelector('#bx-prev'), rm = box.querySelector('#bx-rm'), err = box.querySelector('#bdf-err');
          box.querySelector('[data-cancel]').addEventListener('click', inst.close);
          function picks() { return Array.prototype.slice.call(f.querySelectorAll('[name=courseIds]:checked')).map(function (x) { return x.value; }); }
          function savings() {
            var ids = picks();
            var val = ids.reduce(function (t, id) { var c = courses.find(function (x) { return x.id === id; }); return t + (c ? c.price || 0 : 0); }, 0);
            box.querySelector('#bx-save').innerHTML = val ? 'Courses cost ' + naira(val) + ' separately. <button type="button" class="bd-link" data-fill-orig="' + val + '">Use as normal price</button>' : '';
            box.querySelector('#bd-count').textContent = ids.length ? '· ' + ids.length + ' selected' : '';
            f.querySelectorAll('.bd-opt').forEach(function (l) { l.classList.toggle('on', l.querySelector('input').checked); });
          }
          f.addEventListener('change', savings); savings();
          bindOfferPreview(f);
          f.addEventListener('click', function (e) {
            var t = e.target.closest('[data-fill-orig]'); if (!t) return;
            f.elements.originalPrice.value = t.getAttribute('data-fill-orig'); f.elements.originalPrice.dispatchEvent(new Event('input', { bubbles: true }));
          });
          box.querySelector('#bx-file').addEventListener('change', async function () {
            if (!this.files[0]) return; err.textContent = '';
            try { picked = await bundlePicture(this.files[0]); removed = false; prev.innerHTML = '<img src="' + picked + '" alt="">'; rm.hidden = false; }
            catch (ex) { err.textContent = ex.message; }
            this.value = '';
          });
          rm.addEventListener('click', function () { picked = null; removed = true; prev.innerHTML = '<span>No picture yet</span>'; rm.hidden = true; });
          f.addEventListener('submit', async function (e) {
            e.preventDefault(); err.textContent = '';
            var ids = picks();
            var soonEl = f.querySelector('[name=comingSoon]:checked');
            var body = { title: fv(f, 'title'), description: fv(f, 'description'), price: fv(f, 'price'), active: fv(f, 'active') === 'true', courseIds: ids,
              comingSoon: !!soonEl && soonEl.value === 'true', originalPrice: Number(fv(f, 'originalPrice')) || 0, offerEnds: fv(f, 'offerEnds') };
            if (picked) body.image = picked; else if (removed) body.removeImage = true;
            try {
              await api(isNew ? '/api/staff/bundles' : '/api/staff/bundles/' + encodeURIComponent(it.id), { method: isNew ? 'POST' : 'PATCH', body: body });
              inst.close(); toast(body.comingSoon ? 'Bundle saved as Coming soon.' : 'Bundle saved.'); renderBundles();
            } catch (ex) { err.textContent = ex.message; }
          });
        } });
    }
    var sold = d.bundles.reduce(function (t, b) { return t + (b.sold || 0); }, 0);
    setView(head('Academy', 'Course bundles', 'Packages of courses at one price. Set a crossed-out normal price, a countdown, or mark a bundle Coming soon to build a waiting list.') +
      '<div class="bx-stats"><div><b>' + d.bundles.length + '</b><span>Bundles</span></div><div><b>' + d.bundles.filter(function (b) { return b.active !== false; }).length + '</b><span>Live on the website</span></div><div><b>' + sold + '</b><span>Sold</span></div></div>' +
      '<div class="dt-tools"><span class="muted">Click a bundle to edit it</span><button class="btn btn-solid" type="button" id="bd-new">+ New bundle</button></div>' +
      '<div class="bx-grid">' + (d.bundles.length ? d.bundles.map(function (b, i) {
        return '<article class="bx-card' + (b.active === false ? ' off' : '') + '" style="--i:' + i + '" data-edit="' + esc(b.id) + '" tabindex="0">' +
          '<div class="bx-img">' + (b.hasImage ? '<img loading="lazy" src="/api/bundles/' + esc(b.id) + '/image?v=' + b.imageV + '" alt="">' : '<div class="bx-ph"><span>' + esc(b.title.charAt(0)) + '</span></div>') +
          (b.savingsPercent ? '<em class="bx-save">Save ' + b.savingsPercent + '%</em>' : '') + '<span class="gpill ' + (b.comingSoon ? 'none' : b.active !== false ? 'pass' : 'none') + ' bx-state">' + (b.active === false ? 'Hidden' : b.comingSoon ? 'Coming soon' : 'Live') + '</span></div>' +
          '<div class="bx-body"><h3>' + esc(b.title) + '</h3><p class="bx-price"><b>' + naira(b.price) + '</b>' + (b.value > b.price ? '<s>' + naira(b.value) + '</s>' : '') + '</p>' +
          '<ul class="bx-courses">' + b.courses.map(function (c) { return '<li>' + esc(c.title) + '</li>'; }).join('') + '</ul>' +
          '<div class="bx-foot"><span>' + (b.comingSoon ? (b.waitlistCount || 0) + ' on waiting list' : b.students + ' students · ' + (b.sold || 0) + ' sold') + '</span><span><button class="btn btn-ghost btn-sm" type="button" data-edit="' + esc(b.id) + '">Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del="' + esc(b.id) + '">Delete</button></span></div></div></article>';
      }).join('') : '<div class="empty-state">No bundles yet. Create your first package.</div>') + '</div>');
    document.getElementById('bd-new').addEventListener('click', function () { form(null); });
    view.querySelectorAll('.bx-card').forEach(function (card) {
      card.addEventListener('click', function (e) { if (e.target.closest('[data-del]')) return; form(d.bundles.find(function (x) { return x.id === card.getAttribute('data-edit'); })); });
    });
    view.querySelectorAll('[data-del]').forEach(function (b) {
      b.addEventListener('click', async function () { if (!window.confirm('Delete this bundle?')) return; try { await api('/api/staff/bundles/' + encodeURIComponent(b.getAttribute('data-del')), { method: 'DELETE' }); renderBundles(); } catch (e) { toast(e.message, 'err'); } });
    });
  }

  /* ---------- Course waiting list (admin): demand for coming-soon courses ---------- */
  async function renderWaitlist() {
    if (!isAdmin()) return denied();
    crumb.textContent = 'Course waiting list';
    var d = await api('/api/staff/waitlist');
    var max = d.courses.reduce(function (m, c) { return Math.max(m, c.count); }, 0) || 1;
    setView(head('Demand', 'Course waiting list', 'See how many people want each coming-soon course or bundle, who they are, and launch the class when demand is high enough.') +
      '<div class="bx-stats wl-stats"><div><b data-count="' + d.total + '">0</b><span>Total sign-ups</span></div><div><b data-count="' + d.courses.filter(function (c) { return c.comingSoon; }).length + '">0</b><span>Coming-soon items</span></div>' +
      '<div><b data-count="' + d.courses.reduce(function (m, c) { return Math.max(m, c.count); }, 0) + '">0</b><span>Most wanted course</span></div></div>' +
      (d.courses.length ? d.courses.map(function (c, i) {
        var pct = c.minStudents ? Math.min(100, Math.round(c.count / c.minStudents * 100)) : Math.round(c.count / max * 100);
        return '<section class="box wl-card" style="--i:' + i + '"><div class="wl-top"><div><h2>' + esc(c.title) + (c.kind === 'bundle' ? ' <span class="gpill none">Bundle</span>' : '') + '</h2><p class="muted">' + (c.comingSoon ? '<span class="gpill none">Coming soon</span>' : '<span class="gpill pass">Launched</span>') + ' ' + (c.price ? naira(c.price) : 'Free') + '</p></div>' +
          '<div class="wl-num"><b>' + c.count + '</b><span>' + (c.count === 1 ? 'person waiting' : 'people waiting') + '</span></div></div>' +
          '<div class="wl-meter"><i style="--w:' + pct + '%"></i></div>' +
          '<p class="muted wl-note">' + (c.minStudents ? (c.count >= c.minStudents ? 'Minimum of ' + c.minStudents + ' reached. You can launch this class.' : (c.minStudents - c.count) + ' more needed to reach the minimum of ' + c.minStudents + '.') : 'No minimum set. Add one in the course editor to track readiness.') + '</p>' +
          (c.people.length ? '<div class="dt-wrap"><table class="dt"><thead><tr><th>#</th><th>Name</th><th>Email</th><th>Phone</th><th>Joined</th><th></th></tr></thead><tbody>' +
            c.people.map(function (p, n) { return '<tr><td>' + (n + 1) + '</td><td><b>' + esc(p.name) + '</b></td><td>' + esc(p.email) + '</td><td>' + esc(p.phone || '—') + '</td><td>' + fmt(p.createdAt) + '</td><td>' + (p.notified ? '<span class="gpill pass">Told</span>' : '') + '</td></tr>'; }).join('') +
          '</tbody></table></div>' : '<p class="muted">Nobody has joined yet.</p>') +
          '<div class="row-actions" style="margin-top:14px"><a class="btn btn-ghost btn-sm" href="' + (c.kind === 'bundle' ? '#bundles' : '#courses/' + esc(c.id)) + '">' + (c.kind === 'bundle' ? 'Edit bundle' : 'Edit course') + '</a>' +
          (c.comingSoon ? '<button class="btn btn-solid btn-sm" type="button" data-launch="' + esc(c.id) + '"' + (c.kind === 'bundle' ? ' data-kind="bundle"' : '') + '>Launch and notify ' + c.count + '</button>' : '') + '</div></section>';
      }).join('') : '<div class="empty-state">No coming-soon courses yet. Choose “Coming soon” when you create or edit a course.</div>'));
    view.querySelectorAll('[data-count]').forEach(function (el) {
      var to = Number(el.getAttribute('data-count')), t0 = performance.now();
      (function tick(t) { var p = Math.min(1, (t - t0) / 900); el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(tick); })(t0);
    });
    view.querySelectorAll('[data-launch]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var isB = b.getAttribute('data-kind') === 'bundle';
        if (!window.confirm('Launch this ' + (isB ? 'bundle' : 'course') + ' now? Students can buy straight away and everyone on the list is notified.')) return;
        try { var r = await api('/api/staff/' + (isB ? 'bundles/' : 'courses/') + encodeURIComponent(b.getAttribute('data-launch')) + '/launch', { method: 'POST', body: {} }); toast('Launched. ' + r.notified + ' notified.'); renderWaitlist(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  async function renderBookings() {
    crumb.textContent = 'Bookings and quotes';
    var d = await api('/api/staff/bookings');
    setView(head('Studio', 'Bookings and quotes', 'Send a quotation with a deposit. The client accepts the quotation and pays the deposit online.') +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Client</th><th>Project</th><th>Status</th><th>Quotation</th><th></th></tr></thead><tbody>' +
      (d.bookings.length ? d.bookings.map(function (b, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(b.id) + '"><td><b>' + esc(b.name) + '</b><div class="muted small">' + esc(b.email) + (b.phone ? ' · ' + esc(b.phone) : '') + '</div></td>' +
          '<td><b>' + esc(b.service) + '</b><div class="muted small">' + esc(b.eventDate || 'date to agree') + ' · ' + esc(b.location || '') + '</div><p class="mk-work">' + esc(b.description) + '</p></td>' +
          '<td><span class="gpill ' + (b.status === 'deposit_paid' || b.status === 'completed' ? 'pass' : b.status === 'cancelled' ? 'fail' : 'none') + '">' + esc(b.status.replace('_', ' ')) + '</span></td>' +
          '<td>' + (b.quoteAmount ? naira(b.quoteAmount) + '<div class="muted small">Deposit ' + naira(b.depositAmount) + ' (' + b.depositPercent + '%)</div>' : '<span class="muted">Not quoted</span>') + '</td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-quote="' + esc(b.id) + '">Quote</button> <button class="btn btn-ghost btn-sm" type="button" data-status="' + esc(b.id) + '">Status</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No booking requests yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-quote]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var b = d.bookings.find(function (x) { return x.id === btn.getAttribute('data-quote'); });
        DModal.open({ size: 'sm', eyebrow: 'Quotation', title: esc(b.service), body:
          '<form class="sub-form" id="qf"><div class="field"><label>Total amount in naira</label><input class="input" type="number" min="1" name="q" required value="' + (b.quoteAmount || '') + '"></div>' +
          '<div class="field"><label>Deposit percentage</label><input class="input" type="number" min="0" max="100" name="p" value="' + (b.depositPercent != null ? b.depositPercent : (settingsDefaults.depositPercent || 50)) + '"></div>' +
          '<p class="form-error" id="qf-err" role="alert"></p><div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">Send quotation</button></div></form>',
          onMount: function (box, inst) {
            box.querySelector('[data-cancel]').addEventListener('click', inst.close);
            box.querySelector('#qf').addEventListener('submit', async function (e) {
              e.preventDefault();
              try { await api('/api/staff/bookings/' + encodeURIComponent(b.id), { method: 'PATCH', body: { quoteAmount: fv(e.target, 'q'), depositPercent: fv(e.target, 'p') } });
                inst.close(); toast('Quotation saved. Share the client link: quote.html?token=' + b.token); renderBookings(); }
              catch (ex) { box.querySelector('#qf-err').textContent = ex.message; }
            });
          } });
      });
    });
    view.querySelectorAll('[data-status]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var b = d.bookings.find(function (x) { return x.id === btn.getAttribute('data-status'); });
        var opts = ['requested','quoted','accepted','deposit_paid','completed','cancelled'];
        DModal.open({ size: 'sm', eyebrow: 'Booking', title: 'Set status', body:
          '<form class="sub-form" id="sf2"><div class="field"><label>Status</label><select class="input" name="s">' + opts.map(function (o) { return '<option value="' + o + '"' + (o === b.status ? ' selected' : '') + '>' + o.replace('_', ' ') + '</option>'; }).join('') + '</select></div>' +
          '<div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">Save</button></div></form>',
          onMount: function (box, inst) {
            box.querySelector('[data-cancel]').addEventListener('click', inst.close);
            box.querySelector('#sf2').addEventListener('submit', async function (e) {
              e.preventDefault();
              try { await api('/api/staff/bookings/' + encodeURIComponent(b.id), { method: 'PATCH', body: { status: fv(e.target, 's') } }); inst.close(); renderBookings(); } catch (ex) { toast(ex.message, 'err'); }
            });
          } });
      });
    });
  }

  /* ---------- Refunds and schedule notices (admin) ---------- */
  async function renderRefunds() {
    crumb.textContent = 'Refunds';
    var d = await api('/api/staff/refunds'), n = await api('/api/staff/schedule-notices');
    setView(head('Money', 'Refunds and schedule notices', 'Approve refunds. Paystack refunds are sent automatically when a live key is set; otherwise process them in Paystack and mark them paid here.') +
      '<section class="box"><p class="eyebrow">Refund requests</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Item</th><th>Amount</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>' +
      (d.refunds.length ? d.refunds.map(function (r, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(r.id) + '"><td><b>' + esc(r.student) + '</b><div class="muted small">' + esc(r.email) + '</div></td><td>' + esc(r.item) + '<div class="muted small">' + esc(r.kind) + ' · ' + esc(r.reference) + '</div></td>' +
          '<td>' + naira(r.amount) + '</td><td class="small" style="max-width:260px">' + esc(r.reason) + '</td><td><span class="gpill ' + (r.status === 'paid' ? 'pass' : r.status === 'declined' ? 'fail' : 'none') + '">' + esc(r.status) + '</span></td>' +
          '<td class="dt-act">' + (r.status === 'requested' ? '<button class="btn btn-solid btn-sm" type="button" data-dec="approved">Approve</button> <button class="btn btn-ghost btn-sm" type="button" data-dec="declined">Decline</button>' : r.status === 'approved' ? '<button class="btn btn-solid btn-sm" type="button" data-paid>Mark paid</button>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="muted">No refund requests.</td></tr>') + '</tbody></table></div></section>' +
      '<section class="box" style="margin-top:16px"><p class="eyebrow">Minimum-student notices</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Course</th><th>Start date</th><th>Choice</th><th>Status</th></tr></thead><tbody>' +
      (n.notices.length ? n.notices.map(function (x) { return '<tr><td>' + esc(x.student) + '</td><td>' + esc(x.courseTitle) + '</td><td>' + esc(x.startDate) + '</td><td>' + esc(x.choice || '—') + '</td><td><span class="gpill none">' + esc(x.status) + '</span></td></tr>'; }).join('') : '<tr><td colspan="5" class="muted">No notices. A notice is sent to students when a course with a minimum is close to its start date and has too few students.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-dec]').forEach(function (b) {
      b.addEventListener('click', async function () {
        try { var res = await api('/api/staff/refunds/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')), { method: 'PATCH', body: { status: b.getAttribute('data-dec') } }); toast(res.note || 'Saved.'); renderRefunds(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
    view.querySelectorAll('[data-paid]').forEach(function (b) {
      b.addEventListener('click', async function () {
        try { await api('/api/staff/refunds/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')) + '/mark-paid', { method: 'PATCH', body: {} }); toast('Marked as paid.'); renderRefunds(); }
        catch (e) { toast(e.message, 'err'); }
      });
    });
  }

  /* ---------- Reports and analytics (admin): live, animated ---------- */
  var RP = { timer: null, data: null, metric: 'revenue', range: 30, seen: {}, tweens: {} };
  function rpStop() { clearInterval(RP.timer); RP.timer = null; }
  function rpCompact(n) { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(Math.round(n)); }
  /* Numbers glide from the old value to the new one */
  function rpTween(el, to, money) {
    if (!el) return;
    var from = Number(el.getAttribute('data-v')); if (!isFinite(from)) from = 0;
    el.setAttribute('data-v', to);
    var show = function (v) { el.textContent = money ? naira(Math.round(v)) : Math.round(v).toLocaleString('en-US'); };
    if (from === to) { show(to); return; }
    var t0 = null, dur = 900;
    cancelAnimationFrame(RP.tweens[el.id] || 0);
    var step = function (ts) {
      if (!t0) t0 = ts;
      var p = Math.min(1, (ts - t0) / dur), e = 1 - Math.pow(1 - p, 3);
      show(from + (to - from) * e);
      if (p < 1) RP.tweens[el.id] = requestAnimationFrame(step);
    };
    RP.tweens[el.id] = requestAnimationFrame(step);
    if (from !== 0 || el.getAttribute('data-first') === '0') { var card = el.closest('.lv-kpi'); if (card) { card.classList.remove('lv-bump'); void card.offsetWidth; card.classList.add('lv-bump'); } }
  }
  function rpSpark(vals, colour) {
    var w = 120, h = 34, max = Math.max.apply(null, vals.concat([1])), n = vals.length - 1 || 1;
    var pts = vals.map(function (v, i) { return [(i / n) * w, h - 3 - (v / max) * (h - 8)]; });
    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    return '<svg class="lv-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true"><path class="lv-spark-a" d="' + d + ' L' + w + ' ' + h + ' L0 ' + h + ' Z" fill="' + colour + '" opacity=".14"/><path class="lv-spark-l" pathLength="1" d="' + d + '" fill="none" stroke="' + colour + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>';
  }
  var RP_METRICS = {
    revenue: { label: 'Revenue', colour: '#E0A800', money: true },
    signups: { label: 'New students', colour: '#6BCB77' },
    enrolments: { label: 'Enrolments', colour: '#53BDEB' },
    lessons: { label: 'Lessons completed', colour: '#B28DFF' },
    views: { label: 'Page views', colour: '#FF8A7A' }
  };
  function rpChart(d) {
    var m = RP_METRICS[RP.metric], vals = d.series[RP.metric].slice(-RP.range), days = d.days.slice(-RP.range);
    var W = 800, H = 280, padT = 16, padB = 8, max = Math.max.apply(null, vals.concat([1])) * 1.12, n = vals.length - 1 || 1;
    var X = function (i) { return (i / n) * W; }, Y = function (v) { return padT + (H - padT - padB) * (1 - v / max); };
    var pts = vals.map(function (v, i) { return [X(i), Y(v)]; });
    // smooth line through the points
    var line = pts.map(function (p, i) {
      if (!i) return 'M' + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
      var q = pts[i - 1], cx = (q[0] + p[0]) / 2;
      return 'C' + cx.toFixed(1) + ' ' + q[1].toFixed(1) + ' ' + cx.toFixed(1) + ' ' + p[1].toFixed(1) + ' ' + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }).join(' ');
    var grid = [0, .25, .5, .75, 1].map(function (f) { var y = padT + (H - padT - padB) * f; return '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '"/>'; }).join('');
    var ylab = [1, .75, .5, .25, 0].map(function (f) { return '<span>' + (m.money ? '₦' : '') + rpCompact(max * f) + '</span>'; }).join('');
    var xl = [0, Math.floor(n / 3), Math.floor(2 * n / 3), n].map(function (i) { var dt = new Date(days[i] + 'T12:00:00Z'); return '<span>' + dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) + '</span>'; }).join('');
    var total = vals.reduce(function (t, v) { return t + v; }, 0);
    return '<div class="lv-chart-head"><div><b id="lv-total" data-v="0" data-money="' + (m.money ? 1 : 0) + '">0</b><span>' + esc(m.label) + ' · last ' + RP.range + ' days</span></div></div>' +
      '<div class="lv-plot"><div class="lv-y">' + ylab + '</div><div class="lv-svgwrap" id="lv-svgwrap">' +
        '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="' + esc(m.label) + ' over time">' +
          '<defs><linearGradient id="lvg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="' + m.colour + '" stop-opacity=".42"/><stop offset="1" stop-color="' + m.colour + '" stop-opacity="0"/></linearGradient></defs>' +
          '<g class="lv-grid">' + grid + '</g>' +
          '<path class="lv-area" d="' + line + ' L' + W + ' ' + H + ' L0 ' + H + ' Z" fill="url(#lvg)"/>' +
          '<path class="lv-line" pathLength="1" d="' + line + '" fill="none" stroke="' + m.colour + '" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' +
        '</svg>' +
        '<div class="lv-cross" id="lv-cross" hidden><i></i><u style="background:' + m.colour + '"></u></div><div class="lv-tip" id="lv-tip" hidden></div>' +
      '</div></div><div class="lv-x">' + xl + '</div>' +
      '<script type="application/json" id="lv-vals">' + JSON.stringify({ vals: vals, days: days, money: !!m.money, label: m.label, total: total }) + '<\/script>';
  }
  function rpBindChart() {
    var wrap = document.getElementById('lv-svgwrap'), raw = document.getElementById('lv-vals'); if (!wrap || !raw) return;
    var info = JSON.parse(raw.textContent), tip = document.getElementById('lv-tip'), cross = document.getElementById('lv-cross'), n = info.vals.length - 1 || 1;
    rpTween(document.getElementById('lv-total'), info.total, info.money);
    function move(e) {
      var r = wrap.getBoundingClientRect(), x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left, i = Math.max(0, Math.min(n, Math.round((x / r.width) * n)));
      var max = Math.max.apply(null, info.vals.concat([1])) * 1.12, yy = (16 + 256 * (1 - info.vals[i] / max)) / 280 * r.height;
      cross.hidden = tip.hidden = false;
      cross.style.left = (i / n) * 100 + '%'; cross.querySelector('u').style.top = yy + 'px';
      var dt = new Date(info.days[i] + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
      tip.innerHTML = '<small>' + dt + '</small><b>' + (info.money ? naira(info.vals[i]) : info.vals[i].toLocaleString('en-US')) + '</b>';
      tip.style.left = Math.min(Math.max((i / n) * 100, 12), 88) + '%';
    }
    wrap.addEventListener('mousemove', move); wrap.addEventListener('touchmove', move, { passive: true }); wrap.addEventListener('touchstart', move, { passive: true });
    wrap.addEventListener('mouseleave', function () { cross.hidden = tip.hidden = true; });
  }
  function rpDonut(d) {
    var kinds = { course: ['Courses', '#E0A800'], bundle: ['Bundles', '#6BCB77'], product: ['Digital products', '#53BDEB'], deposit: ['Studio deposits', '#B28DFF'] };
    var items = Object.keys(d.byKind).map(function (k) { return { k: k, label: (kinds[k] || [k])[0], colour: (kinds[k] || [0, '#FF8A7A'])[1], v: d.byKind[k] }; }).filter(function (x) { return x.v > 0; });
    var total = items.reduce(function (t, x) { return t + x.v; }, 0), R = 52, C = 2 * Math.PI * R, off = 0;
    var arcs = items.map(function (x, i) {
      var len = total ? (x.v / total) * C : 0, el = '<circle class="lv-arc" cx="70" cy="70" r="' + R + '" fill="none" stroke="' + x.colour + '" stroke-width="16" stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '" style="--d:' + i * 0.12 + 's" transform="rotate(-90 70 70)"/>';
      off += len; return el;
    }).join('');
    return '<div class="lv-donut"><svg viewBox="0 0 140 140" aria-hidden="true"><circle cx="70" cy="70" r="' + R + '" fill="none" stroke="rgba(244,244,240,.07)" stroke-width="16"/>' + arcs + '</svg><div class="lv-donut-mid"><b>' + naira(total) + '</b><span>all-time sales</span></div></div>' +
      '<ul class="lv-legend">' + (items.length ? items.map(function (x) { return '<li><i style="background:' + x.colour + '"></i><span>' + esc(x.label) + '</span><b>' + Math.round(x.v / total * 100) + '%</b></li>'; }).join('') : '<li class="muted">No sales yet.</li>') + '</ul>';
  }
  function rpCourses(d) {
    var max = Math.max.apply(null, d.courses.map(function (c) { return c.students; }).concat([1]));
    return d.courses.length ? d.courses.map(function (c, i) {
      var R = 17, C = 2 * Math.PI * R;
      return '<div class="lv-course" style="--i:' + i + '"><div class="lv-ring"><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="' + R + '" fill="none" stroke="rgba(244,244,240,.08)" stroke-width="4"/><circle class="lv-ring-v" cx="22" cy="22" r="' + R + '" fill="none" stroke="#6BCB77" stroke-width="4" stroke-linecap="round" stroke-dasharray="' + (c.completion / 100 * C).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 22 22)"/></svg><b>' + c.completion + '%</b></div>' +
        '<div class="lv-cmain"><div class="lv-ctop"><b>' + esc(c.title) + '</b><span>' + c.students.toLocaleString('en-US') + (c.students === 1 ? ' student' : ' students') + '</span></div><div class="lv-bar"><i style="--w:' + Math.max(c.students ? 3 : 0, Math.round(c.students / max * 100)) + '%"></i></div></div></div>';
    }).join('') : '<p class="muted">No courses yet.</p>';
  }
  function rpFeed(d) {
    var ICO = { sale: '₦', signup: '＋', enrol: '🎓', work: '✎', class: '●', lesson: '✓' };
    var CLS = { sale: 'gold', signup: 'green', enrol: 'blue', work: 'purple', class: 'coral', lesson: 'green' };
    return d.feed.length ? d.feed.map(function (f) {
      var key = f.kind + f.t + f.text, fresh = RP.seen[key] === undefined && Object.keys(RP.seen).length > 0;
      RP.seen[key] = 1;
      return '<li class="' + (fresh ? 'lv-new' : '') + '"><span class="lv-fi ' + CLS[f.kind] + '">' + (ICO[f.kind] || '•') + '</span><div><b>' + esc(f.text) + '</b><small>' + rpAgo(f.t) + '</small></div></li>';
    }).join('') : '<li class="muted">Activity will appear here as it happens.</li>';
  }
  function rpAgo(iso) {
    var s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 10) return 'just now'; if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return Math.floor(s / 86400) + ' d ago';
  }
  function rpTasks(k) {
    var t = [['Assignments to mark', k.pendingGrading, '#assignments'], ['Payments to review', k.pendingOrders, '#payments'], ['Refund requests', k.pendingRefunds, '#refunds'], ['Certificate requests', k.pendingCerts, '#certificates'], ['Late installments', k.plansLate || 0, '#installments']];
    return t.map(function (x) { return '<a class="lv-task' + (x[1] ? ' hot' : '') + '" href="' + x[2] + '"><span>' + x[0] + '</span><b>' + x[1] + '</b></a>'; }).join('');
  }
  var RP_KPIS = [
    ['revenueToday', 'Revenue today', '#E0A800', true, 'revenue'], ['revenue30', 'Revenue, 30 days', '#E0A800', true, 'revenue'],
    ['students', 'Students', '#6BCB77', false, 'signups'], ['enrollments', 'Active enrolments', '#53BDEB', false, 'enrolments'],
    ['online', 'Online now', '#FF8A7A', false, 'views'], ['liveNow', 'Live classes now', '#E5534B', false, null],
    ['lessonsToday', 'Lessons completed today', '#B28DFF', false, 'lessons'], ['viewsToday', 'Page views today', '#FF8A7A', false, 'views']
  ];
  function rpPaint(d, first) {
    var k = d.kpi, root = document.getElementById('lv-root'); if (!root) return;
    RP.data = d;
    RP_KPIS.forEach(function (c) { rpTween(document.getElementById('lv-k-' + c[0]), k[c[0]], c[3]); });
    var sub = document.getElementById('lv-sub-online'); if (sub) sub.textContent = k.onlineStudents + ' signed-in students';
    var chartSig = RP.metric + RP.range + JSON.stringify(d.series[RP.metric].slice(-RP.range));
    if (RP.chartSig !== chartSig) { RP.chartSig = chartSig; document.getElementById('lv-chart').innerHTML = rpChart(d); rpBindChart(); }
    var dn = document.getElementById('lv-donut'); var dsig = JSON.stringify(d.byKind); if (RP.dsig !== dsig) { RP.dsig = dsig; dn.innerHTML = rpDonut(d); }
    var cs = document.getElementById('lv-courses'); var csig = JSON.stringify(d.courses); if (RP.csig !== csig) { RP.csig = csig; cs.innerHTML = rpCourses(d); }
    document.getElementById('lv-feed').innerHTML = rpFeed(d);
    document.getElementById('lv-tasks').innerHTML = rpTasks(k);
    document.getElementById('lv-now').innerHTML =
      (d.liveSessions.length ? d.liveSessions.map(function (s) { return '<div class="lv-live"><i></i><div><b>' + esc(s.title) + '</b><small>' + esc(s.course) + '</small></div><span>' + s.attendees + ' joined</span></div>'; }).join('') : '<p class="muted lv-none">No class is live right now.</p>') +
      (d.activeNow.length ? '<div class="lv-people">' + d.activeNow.map(function (p) { return '<span title="' + esc(p.page) + '">' + esc(p.name) + '</span>'; }).join('') + '</div>' : '');
    var pmax = Math.max.apply(null, d.pages.map(function (p) { return p.views; }).concat([1]));
    document.getElementById('lv-pages').innerHTML = d.pages.length ? d.pages.map(function (p, i) { return '<div class="lv-page" style="--i:' + i + '"><span>' + esc(p.page.replace(/^\//, '')) + '</span><div class="lv-bar thin"><i style="--w:' + Math.max(3, Math.round(p.views / pmax * 100)) + '%"></i></div><b>' + p.views.toLocaleString('en-US') + '</b></div>'; }).join('') : '<p class="muted">Page views will show here.</p>';
    var q = document.getElementById('lv-extra'); if (q) q.innerHTML =
      '<div><b>' + k.liveShare + '%</b><span>attend live (the rest watch recordings)</span></div><div><b>' + k.messagesToday + '</b><span>community messages today</span></div><div><b>' + k.signupsToday + '</b><span>new students today</span></div><div><b>' + naira(k.refunded) + '</b><span>refunded in total</span></div>';
    var st = document.getElementById('lv-stamp'); if (st) { st.setAttribute('data-at', d.at); st.textContent = 'Updated just now'; }
    root.classList.add('lv-ready');
  }
  var rpBusy = false;
  async function rpPoll() {
    if (!document.getElementById('lv-root')) { rpStop(); return; }
    if (document.hidden || rpBusy) return;
    rpBusy = true;
    try { var d = await api('/api/staff/live-stats'); if (document.getElementById('lv-root')) rpPaint(d); var dot = document.getElementById('lv-dot'); if (dot) dot.classList.remove('off'); }
    catch (e) { var dot2 = document.getElementById('lv-dot'); if (dot2) dot2.classList.add('off'); }
    finally { rpBusy = false; }
  }
  // QR codes for adverts: make a code per advert, then see scans, signups and buyers for each.
  function qrCard(d) {
    var root = document.getElementById('lv-root'); if (!root || document.getElementById('qr-card')) return;
    var pct = d.qrPercent || 15, days = d.qrDays || 7;
    var sec = document.createElement('section'); sec.id = 'qr-card'; sec.className = 'lv-card qr-admin';
    sec.innerHTML = '<p class="lv-t">QR code for adverts <small>' + pct + '% off for ' + days + ' days on the first purchase</small></p>' +
      '<div class="qr-admin-grid"><div class="qr-make"><label>Name this advert<input id="qr-src" maxlength="30" value="flyer" placeholder="e.g. flyer-lagos"></label>' +
      '<p class="muted" id="qr-link"></p><div class="qr-btns"><button class="btn btn-primary btn-sm" id="qr-png" type="button">Download PNG</button><button class="btn btn-ghost btn-sm" id="qr-svg" type="button">Download SVG</button><button class="btn btn-ghost btn-sm" id="qr-copy" type="button">Copy link</button></div></div>' +
      '<div class="qr-img" id="qr-img"></div></div>' +
      '<div id="qr-table"></div>';
    root.appendChild(sec);
    var src = sec.querySelector('#qr-src'), cur = null;
    function url() { var s = (src.value || 'ad').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 30) || 'ad'; return location.origin + '/signup.html?qr=' + s; }
    function draw() {
      var u = url(); sec.querySelector('#qr-link').textContent = u;
      if (!window.qrcode) { sec.querySelector('#qr-img').textContent = 'QR library missing'; return; }
      var q = window.qrcode(0, 'M'); q.addData(u); q.make(); cur = q;
      sec.querySelector('#qr-img').innerHTML = q.createSvgTag(6, 4);
    }
    function save(name, blob) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000); }
    src.addEventListener('input', draw); draw();
    sec.querySelector('#qr-svg').onclick = function () { save('qr-' + url().split('=')[1] + '.svg', new Blob([cur.createSvgTag(10, 4)], { type: 'image/svg+xml' })); };
    sec.querySelector('#qr-png').onclick = function () {
      var n = cur.getModuleCount(), cs = 12, m = 4, size = (n + m * 2) * cs, c = document.createElement('canvas'); c.width = c.height = size;
      var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, size, size); x.fillStyle = '#000';
      for (var r = 0; r < n; r++) for (var k = 0; k < n; k++) if (cur.isDark(r, k)) x.fillRect((k + m) * cs, (r + m) * cs, cs, cs);
      c.toBlob(function (b) { save('qr-' + url().split('=')[1] + '.png', b); });
    };
    sec.querySelector('#qr-copy').onclick = function () { try { navigator.clipboard.writeText(url()); toast('Link copied'); } catch (e) {} };
    function table(list) {
      sec.querySelector('#qr-table').innerHTML = list.length ? '<table class="tbl"><thead><tr><th>Advert</th><th>Scans</th><th>Sign-ups</th><th>Buyers</th><th>Last scan</th></tr></thead><tbody>' +
        list.map(function (q) { return '<tr><td><b>' + esc(q.src) + '</b></td><td>' + q.scans + '</td><td>' + q.signups + '</td><td>' + q.buyers + '</td><td>' + (q.lastScanAt ? new Date(q.lastScanAt).toLocaleString() : '-') + '</td></tr>'; }).join('') + '</tbody></table>' : '<p class="muted">No scans yet. Print the code on your advert and results will show here.</p>';
    }
    table(d.qr || []);
    var t = setInterval(function () { if (!document.getElementById('qr-card')) return clearInterval(t); if (document.hidden) return; api('/api/staff/live-stats').then(function (x) { table(x.qr || []); }).catch(function () {}); }, 30000);
  }
  async function renderReports() {
    crumb.textContent = 'Reports and analytics';
    rpStop(); RP.seen = {}; RP.chartSig = RP.dsig = RP.csig = null;
    var d = await api('/api/staff/live-stats'), r = await api('/api/staff/reports/revenue');
    setTimeout(function () { qrCard(d); }, 0);
    var kp = RP_KPIS.map(function (c, i) {
      var spark = c[4] ? rpSpark(d.series[c[4]].slice(-14), c[2]) : '<div class="lv-pulsebar"><i></i><i></i><i></i><i></i><i></i></div>';
      return '<article class="lv-kpi" style="--i:' + i + ';--c:' + c[2] + '"><span>' + c[1] + '</span><b id="lv-k-' + c[0] + '" data-v="0" data-first="1">0</b>' + (c[0] === 'online' ? '<small id="lv-sub-online"></small>' : '') + spark + '</article>';
    }).join('');
    setView('<div id="lv-root" class="lv-root">' +
      '<header class="view-head lv-head"><div><p class="eyebrow">Business</p><h1>Reports &amp; analytics</h1><p class="muted">Everything here updates by itself. No refresh needed.</p></div>' +
        '<div class="lv-status"><span class="lv-badge"><i id="lv-dot"></i>LIVE</span><small id="lv-stamp">Updated just now</small><a class="btn btn-ghost btn-sm" href="/api/staff/reports/revenue?format=csv">Download sales (CSV)</a></div></header>' +
      '<div class="lv-kpis">' + kp + '</div>' +
      '<div class="lv-grid2">' +
        '<section class="lv-card lv-main"><div class="lv-tabs" id="lv-tabs" role="tablist">' + Object.keys(RP_METRICS).map(function (k) { return '<button type="button" role="tab" data-m="' + k + '" class="' + (k === RP.metric ? 'on' : '') + '">' + RP_METRICS[k].label + '</button>'; }).join('') +
          '<span class="lv-range" id="lv-range"><button type="button" data-r="7" class="' + (RP.range === 7 ? 'on' : '') + '">7d</button><button type="button" data-r="30" class="' + (RP.range === 30 ? 'on' : '') + '">30d</button></span></div><div id="lv-chart"></div></section>' +
        '<section class="lv-card"><p class="lv-t">Where sales come from</p><div id="lv-donut"></div></section>' +
      '</div>' +
      '<div class="lv-grid3">' +
        '<section class="lv-card"><p class="lv-t">Courses <small>learners and completion</small></p><div id="lv-courses"></div></section>' +
        '<section class="lv-card"><p class="lv-t">Live activity <span class="lv-badge sm"><i></i>realtime</span></p><ul class="lv-feed" id="lv-feed"></ul></section>' +
        '<section class="lv-card"><p class="lv-t">Right now</p><div id="lv-now"></div><p class="lv-t" style="margin-top:18px">Needs your attention</p><div class="lv-tasks" id="lv-tasks"></div></section>' +
      '</div>' +
      '<div class="lv-grid2 even"><section class="lv-card"><p class="lv-t">Most visited pages <small>30 days</small></p><div id="lv-pages"></div></section>' +
        '<section class="lv-card"><p class="lv-t">Learning health</p><div class="lv-extra" id="lv-extra"></div></section></div>' +
      '<section class="lv-card" style="margin-top:16px"><p class="lv-t">Sales by item</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Item</th><th>Type</th><th>Orders</th><th>Amount</th></tr></thead><tbody>' +
        (r.byItem.length ? r.byItem.map(function (i) { return '<tr><td>' + esc(i.item) + '</td><td class="muted small">' + esc(i.kind) + '</td><td>' + i.count + '</td><td>' + naira(i.amount) + '</td></tr>'; }).join('') : '<tr><td colspan="4" class="muted">No sales yet.</td></tr>') + '</tbody></table></div></section></div>');
    document.getElementById('lv-tabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-m]'), rg = e.target.closest('[data-r]');
      if (b) { RP.metric = b.getAttribute('data-m'); view.querySelectorAll('#lv-tabs [data-m]').forEach(function (x) { x.classList.toggle('on', x === b); }); }
      if (rg) { RP.range = Number(rg.getAttribute('data-r')); view.querySelectorAll('#lv-range [data-r]').forEach(function (x) { x.classList.toggle('on', x === rg); }); }
      if (b || rg) { RP.chartSig = null; rpPaint(RP.data); }
    });
    rpPaint(d, true);
    RP.timer = setInterval(rpPoll, 12000);
    window.addEventListener('debone:refresh', function onR() { if (!document.getElementById('lv-root')) return window.removeEventListener('debone:refresh', onR); rpPoll(); });
    var tick = setInterval(function () { var st = document.getElementById('lv-stamp'); if (!st) return clearInterval(tick); var at = st.getAttribute('data-at'); if (at) { var s = Math.round((Date.now() - new Date(at).getTime()) / 1000); st.textContent = s < 5 ? 'Updated just now' : 'Updated ' + s + 's ago'; } }, 1000);
  }

  /* ---------- Community moderation and suspensions (admin) ---------- */
  async function renderCommunityAdmin() {
    crumb.textContent = 'Community';
    var d = await api('/api/staff/community'), users = (await api('/api/staff/users')).users.filter(function (u) { return u.role === 'student'; });
    setView(head('Community', 'Community moderation', 'Hide or remove posts that break the rules. Suspend a student who keeps breaking them.') +
      '<section class="box"><div class="row-actions"><select class="input" id="sus-user"><option value="">Choose a student…</option>' + users.map(function (u) { return '<option value="' + esc(u.id) + '">' + esc(u.name) + ' · ' + esc(u.email) + (u.suspended ? ' (suspended)' : '') + '</option>'; }).join('') + '</select>' +
      '<button class="btn btn-ghost" type="button" id="sus-go">Suspend</button><button class="btn btn-solid" type="button" id="unsus-go">Restore</button></div></section>' +
      '<section class="box" style="margin-top:16px"><div class="dt-wrap"><table class="dt"><thead><tr><th>Post</th><th>Course</th><th>Replies</th><th>Status</th><th></th></tr></thead><tbody>' +
      (d.threads.length ? d.threads.map(function (t) {
        return '<tr data-kind="threads" data-id="' + esc(t.id) + '"><td><b>' + esc(t.title) + '</b><div class="muted small">' + esc(t.authorName) + '</div><p class="mk-work">' + esc(t.body) + '</p>' +
          t.replies.map(function (r) { return '<div class="cm-reply small" data-kind="replies" data-id="' + esc(r.id) + '"><b>' + esc(r.authorName) + '</b> ' + esc(r.body) + ' <button class="btn btn-ghost btn-sm" type="button" data-hide-r="' + (r.hidden ? '0' : '1') + '">' + (r.hidden ? 'Show' : 'Hide') + '</button> <button class="btn btn-ghost btn-sm" type="button" data-del-r>Delete</button></div>'; }).join('') + '</td>' +
          '<td class="small">' + esc(t.course) + '</td><td>' + t.replies.length + '</td><td><span class="gpill ' + (t.hidden ? 'fail' : 'pass') + '">' + (t.hidden ? 'Hidden' : 'Visible') + '</span></td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-hide-t="' + (t.hidden ? '0' : '1') + '">' + (t.hidden ? 'Show' : 'Hide') + '</button> <button class="btn btn-ghost btn-sm" type="button" data-del-t>Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No posts yet.</td></tr>') + '</tbody></table></div></section>');
    function setSus(flag) {
      var id = document.getElementById('sus-user').value; if (!id) return toast('Choose a student first.', 'err');
      api('/api/staff/users/' + encodeURIComponent(id) + '/suspend', { method: 'POST', body: { suspended: flag } }).then(function () { toast(flag ? 'Student suspended.' : 'Student restored.'); renderCommunityAdmin(); }).catch(function (e) { toast(e.message, 'err'); });
    }
    document.getElementById('sus-go').addEventListener('click', function () { setSus(true); });
    document.getElementById('unsus-go').addEventListener('click', function () { setSus(false); });
    view.querySelectorAll('[data-hide-t]').forEach(function (b) { b.addEventListener('click', function () { var tr = b.closest('tr'); api('/api/staff/community/threads/' + encodeURIComponent(tr.getAttribute('data-id')), { method: 'PATCH', body: { hidden: b.getAttribute('data-hide-t') === '1' } }).then(renderCommunityAdmin).catch(function (e) { toast(e.message, 'err'); }); }); });
    view.querySelectorAll('[data-del-t]').forEach(function (b) { b.addEventListener('click', function () { if (!window.confirm('Delete this post and its replies?')) return; var tr = b.closest('tr'); api('/api/staff/community/threads/' + encodeURIComponent(tr.getAttribute('data-id')), { method: 'DELETE' }).then(renderCommunityAdmin).catch(function (e) { toast(e.message, 'err'); }); }); });
    view.querySelectorAll('[data-hide-r]').forEach(function (b) { b.addEventListener('click', function () { var el = b.closest('[data-kind]'); api('/api/staff/community/replies/' + encodeURIComponent(el.getAttribute('data-id')), { method: 'PATCH', body: { hidden: b.getAttribute('data-hide-r') === '1' } }).then(renderCommunityAdmin).catch(function (e) { toast(e.message, 'err'); }); }); });
    view.querySelectorAll('[data-del-r]').forEach(function (b) { b.addEventListener('click', function () { var el = b.closest('[data-kind]'); api('/api/staff/community/replies/' + encodeURIComponent(el.getAttribute('data-id')), { method: 'DELETE' }).then(renderCommunityAdmin).catch(function (e) { toast(e.message, 'err'); }); }); });
  }

  /* ---------- Talent profiles (admin) ---------- */
  async function renderTalent() {
    crumb.textContent = 'Talent profiles';
    var d = await api('/api/staff/portfolios');
    setView(head('Talent', 'Talent profiles', 'Only approved profiles appear in the public talent directory.') +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Profile</th><th>Status</th><th></th></tr></thead><tbody>' +
      (d.portfolios.length ? d.portfolios.map(function (p) {
        return '<tr data-id="' + esc(p.id) + '"><td><b>' + esc(p.name) + '</b><div class="muted small">' + esc(p.email) + '</div></td><td><b>' + esc(p.headline) + '</b><p class="mk-work">' + esc(p.bio || '') + '</p><div class="small muted">' + esc((p.skills || []).join(', ')) + '</div>' + (p.workUrl ? '<a class="mk-link" href="' + esc(p.workUrl) + '" target="_blank" rel="noopener">Work ↗</a>' : '') + '</td>' +
          '<td><span class="gpill ' + (p.status === 'approved' ? 'pass' : p.status === 'rejected' ? 'fail' : 'none') + '">' + esc(p.status) + '</span></td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-pst="approved">Approve</button> <button class="btn btn-ghost btn-sm" type="button" data-pst="rejected">Reject</button></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">No profiles yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-pst]').forEach(function (b) { b.addEventListener('click', function () { api('/api/staff/portfolios/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')), { method: 'PATCH', body: { status: b.getAttribute('data-pst') } }).then(function () { toast('Saved.'); renderTalent(); }).catch(function (e) { toast(e.message, 'err'); }); }); });
  }

  /* ---------- Challenges (admin) ---------- */
  async function renderChallenges() {
    crumb.textContent = 'Monthly challenges';
    var d = await api('/api/staff/challenges');
    function form(c) {
      var isNew = !c, it = c || {};
      DModal.open({ size: 'md', eyebrow: isNew ? 'New challenge' : 'Edit challenge', title: isNew ? 'Start a challenge' : esc(it.title), body:
        '<form class="sub-form" id="chf"><div class="field"><label>Title</label><input class="input" name="title" required maxlength="120" value="' + esc(it.title || '') + '"></div>' +
        '<div class="field"><label>Bundle cover image (PNG/JPEG/WebP, max 500 KB)</label><input class="input" type="file" name="bundleImage" accept="image/png,image/jpeg,image/webp"></div>' +
        '<div class="field"><label>Description</label><textarea class="input" name="description" rows="2" maxlength="1000">' + esc(it.description || '') + '</textarea></div>' +
        '<div class="field"><label>Rules</label><textarea class="input" name="rules" rows="2" maxlength="1000">' + esc(it.rules || '') + '</textarea></div>' +
        '<div class="grid-2"><div class="field"><label>Category</label><input class="input" name="category" maxlength="60" value="' + esc(it.category || '') + '" placeholder="Best AI video"></div>' +
        '<div class="field"><label>Closing date</label><input class="input" type="date" name="deadline" required value="' + esc(it.deadline || '') + '"></div></div>' +
        '<p class="form-error" id="chf-err" role="alert"></p><div class="sub-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-solid">' + (isNew ? 'Start challenge' : 'Save changes') + '</button></div></form>',
        onMount: function (box, inst) {
          box.querySelector('[data-cancel]').addEventListener('click', inst.close);
          box.querySelector('#chf').addEventListener('submit', async function (e) {
            e.preventDefault();
            var f = e.target, err = box.querySelector('#chf-err'); err.textContent = '';
            try { await api(isNew ? '/api/staff/challenges' : '/api/staff/challenges/' + encodeURIComponent(it.id), { method: isNew ? 'POST' : 'PATCH', body: { title: fv(f, 'title'), description: fv(f, 'description'), rules: fv(f, 'rules'), category: fv(f, 'category'), deadline: fv(f, 'deadline') } });
              inst.close(); toast('Challenge saved.'); renderChallenges(); } catch (ex) { err.textContent = ex.message; }
          });
        } });
    }
    setView(head('Community', 'Monthly challenges', 'Start a challenge, review the entries, pick a winner and showcase the best work.') +
      '<div class="dt-tools"><span class="muted">' + d.challenges.length + ' challenges</span><button class="btn btn-solid" type="button" id="ch-new">New challenge</button></div>' +
      '<section class="box"><div class="dt-wrap"><table class="dt"><thead><tr><th>Challenge</th><th>Closes</th><th>Entries</th><th></th></tr></thead><tbody>' +
      (d.challenges.length ? d.challenges.map(function (c) {
        return '<tr data-id="' + esc(c.id) + '"><td><b>' + esc(c.title) + '</b><div class="muted small">' + esc(c.category || '') + '</div></td><td>' + esc(c.deadline) + '</td><td>' + c.entries + '</td>' +
          '<td class="dt-act"><button class="btn btn-ghost btn-sm" type="button" data-entries>Entries</button> <button class="btn btn-ghost btn-sm" type="button" data-edit>Edit</button> <button class="btn btn-ghost btn-sm" type="button" data-del>Delete</button></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">No challenges yet.</td></tr>') + '</tbody></table></div></section>');
    document.getElementById('ch-new').addEventListener('click', function () { form(null); });
    view.querySelectorAll('[data-edit]').forEach(function (b) { b.addEventListener('click', function () { form(d.challenges.find(function (c) { return c.id === b.closest('tr').getAttribute('data-id'); })); }); });
    view.querySelectorAll('[data-del]').forEach(function (b) { b.addEventListener('click', function () { if (!window.confirm('Delete this challenge and its entries?')) return; api('/api/staff/challenges/' + encodeURIComponent(b.closest('tr').getAttribute('data-id')), { method: 'DELETE' }).then(renderChallenges).catch(function (e) { toast(e.message, 'err'); }); }); });
    view.querySelectorAll('[data-entries]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.closest('tr').getAttribute('data-id');
        var r = await api('/api/staff/challenges/' + encodeURIComponent(id) + '/entries');
        DModal.open({ size: 'lg', eyebrow: 'Entries', title: r.entries.length + ' entries', body:
          '<div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Work</th><th>Note</th><th></th></tr></thead><tbody>' +
          (r.entries.length ? r.entries.map(function (e) {
            return '<tr data-eid="' + esc(e.id) + '"><td><b>' + esc(e.name) + '</b><div class="muted small">' + esc(e.email) + '</div></td><td><a class="mk-link" href="' + esc(e.link) + '" target="_blank" rel="noopener">Open ↗</a></td><td class="small">' + esc(e.note || '') + '</td>' +
              '<td class="dt-act"><button class="btn ' + (e.winner ? 'btn-solid' : 'btn-ghost') + ' btn-sm" type="button" data-win="' + (e.winner ? '0' : '1') + '">' + (e.winner ? 'Winner ✓' : 'Pick as winner') + '</button> <button class="btn btn-ghost btn-sm" type="button" data-show="' + (e.showcased ? '0' : '1') + '">' + (e.showcased ? 'Remove from showcase' : 'Showcase') + '</button></td></tr>';
          }).join('') : '<tr><td colspan="4" class="muted">No entries yet.</td></tr>') + '</tbody></table></div>', onMount: function (box) {
            box.querySelectorAll('[data-win]').forEach(function (x) { x.addEventListener('click', function () { api('/api/staff/challenge-entries/' + encodeURIComponent(x.closest('tr').getAttribute('data-eid')), { method: 'PATCH', body: { winner: x.getAttribute('data-win') === '1' } }).then(function () { toast('Saved. The student has been told.'); renderChallenges(); }).catch(function (e) { toast(e.message, 'err'); }); }); });
            box.querySelectorAll('[data-show]').forEach(function (x) { x.addEventListener('click', function () { api('/api/staff/challenge-entries/' + encodeURIComponent(x.closest('tr').getAttribute('data-eid')), { method: 'PATCH', body: { showcased: x.getAttribute('data-show') === '1' } }).then(function () { toast('Saved.'); renderChallenges(); }).catch(function (e) { toast(e.message, 'err'); }); }); });
          } });
      });
    });
  }

  /* ---------- Referrals (admin) ---------- */
  async function renderReferrals() {
    crumb.textContent = 'Referrals';
    var d = await api('/api/staff/referrals'), w = (await api('/api/staff/withdrawals')).withdrawals;
    var waiting = w.filter(function (x) { return x.status === 'requested'; });
    setView(head('Growth', 'Referrals and withdrawals', 'Students earn a share of every payment their friends make. Approve a withdrawal once you have sent the money to the student\'s account.') +
      '<section class="box"><p class="eyebrow">Withdrawals waiting for approval (' + waiting.length + ')</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Amount</th><th>Paying friends</th><th>Bank account</th><th></th></tr></thead><tbody>' +
      (waiting.length ? waiting.map(function (x, i) {
        return '<tr style="--i:' + i + '" data-id="' + esc(x.id) + '"><td><b>' + esc(x.student) + '</b><div class="muted small">' + esc(x.email) + '</div></td><td><b>' + naira(x.amount) + '</b></td><td>' + x.friends + '</td>' +
          '<td class="small">' + esc(x.accountName) + '<br>' + esc(x.bankName) + ' · <b>' + esc(x.accountNumber) + '</b></td>' +
          '<td class="dt-act"><button class="btn btn-solid btn-sm" type="button" data-wd="approved">Approve</button> <button class="btn btn-ghost btn-sm" type="button" data-wd="declined">Decline</button></td></tr>';
      }).join('') : '<tr><td colspan="5" class="muted">No withdrawals waiting.</td></tr>') + '</tbody></table></div></section>' +
      '<section class="box" style="margin-top:16px"><p class="eyebrow">Withdrawal history</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Amount</th><th>Requested</th><th>Status</th></tr></thead><tbody>' +
      (w.filter(function (x) { return x.status !== 'requested'; }).length ? w.filter(function (x) { return x.status !== 'requested'; }).map(function (x) {
        return '<tr><td>' + esc(x.student) + '</td><td>' + naira(x.amount) + '</td><td>' + esc(fmt(x.createdAt)) + '</td><td><span class="gpill ' + (x.status === 'approved' ? 'pass' : 'fail') + '">' + esc(x.status) + '</span></td></tr>';
      }).join('') : '<tr><td colspan="4" class="muted">No decisions yet.</td></tr>') + '</tbody></table></div></section>' +
      '<section class="box" style="margin-top:16px"><p class="eyebrow">Referrers</p><div class="dt-wrap"><table class="dt"><thead><tr><th>Student</th><th>Code</th><th>Friends</th><th>Paying</th><th>Earned</th><th>Balance</th></tr></thead><tbody>' +
      (d.referrers.length ? d.referrers.map(function (r) { return '<tr><td><b>' + esc(r.name) + '</b><div class="muted small">' + esc(r.email) + '</div></td><td><b>' + esc(r.code) + '</b></td><td>' + r.referred + '</td><td>' + r.paidFriends + '</td><td>' + naira(r.earned) + '</td><td>' + naira(r.balance) + '</td></tr>'; }).join('') : '<tr><td colspan="6" class="muted">No referrals yet.</td></tr>') + '</tbody></table></div></section>');
    view.querySelectorAll('[data-wd]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.closest('tr').getAttribute('data-id'), status = b.getAttribute('data-wd');
        b.disabled = true;
        api('/api/staff/withdrawals/' + encodeURIComponent(id), { method: 'PATCH', body: { status: status } })
          .then(function () { toast(status === 'approved' ? 'Withdrawal approved. The student has been told.' : 'Withdrawal declined. The rewards are back in the balance.'); renderReferrals(); })
          .catch(function (e) { toast(e.message, 'err'); b.disabled = false; });
      });
    });
  }

  /* ---------- Business rules (admin) ---------- */
  var settingsDefaults = {};
  async function renderRules() {
    crumb.textContent = 'Business rules';
    var s = (await api('/api/settings')).settings;
    settingsDefaults = s;
    var f = function (name, label, type) { return '<div class="field"><label>' + esc(label) + '</label><input class="input" type="' + (type || 'number') + '" name="' + name + '" value="' + esc(s[name] != null ? s[name] : '') + '"></div>'; };
    setView(head('System', 'Business rules', 'These are the default rules the website follows. Change them here and the change applies straight away.') +
      '<section class="box"><form class="sub-form" id="rules-form">' +
        '<div class="grid-3">' + f('replayDays','Replay available for (days after the course ends)') + f('downloadLimit','Downloads allowed per product') + f('downloadDays','Download access lasts (days)') + '</div>' +
        '<div class="grid-3">' + f('depositPercent','Studio deposit (% of quotation)') + f('refundWindowDays','Refund window (days after payment)') + f('noticeDays','Notice before a course that is short of students (days)') + '</div>' +
        '<div class="grid-3">' + f('referralDiscountPercent','Friend discount on first course (%)') + f('referrerRewardPercent','Your reward: % of every amount your friend pays') + f('withdrawMinReferrals','Paying friends needed to withdraw') + f('certMinPercent','Minimum % to pass an assignment for a certificate') + '</div>' +
        '<div class="bank-edit"><p class="rf2-label">Installment payments (courses and bundles)</p><p class="muted small">Students may pay in 2 or 3 installments (60/40 or 50/30/20). The first payment opens the course and every payment falls due before the course ends. Late payments: reminder, then a grace period, then access is paused until they pay.</p>' +
        '<div class="set-announce"><label class="set-toggle"><input type="checkbox" name="installmentsOn"' + (s.installmentsOn !== false ? ' checked' : '') + '><span class="set-slider"></span><b>Offer installment payments</b></label></div>' +
        '<div class="grid-3">' + f('installmentMinPrice','Only offer installments above this price (₦)') + f('installmentIntervalDays','Days between installments (shorter if the course is short)') + f('installmentGraceDays','Grace period after the due date (days) before access pauses') + '</div>' +
        '<div class="grid-3">' + f('installmentDefaultDays','Days overdue before the plan is flagged for your decision') + '</div></div>' +
        '<div class="set-announce"><label class="set-toggle"><input type="checkbox" name="allowResubmission"' + (s.allowResubmission !== false ? ' checked' : '') + '><span class="set-slider"></span><b>Students may resubmit work the team asks them to improve</b></label></div>' +
        '<div class="bank-edit"><p class="rf2-label">Bank accounts students transfer to</p><p class="muted small">These accounts appear on every payment page. Students see the account name and number exactly as you type them here.</p>' +
        '<div class="grid-3">' + f('bankOneBank','Account 1: bank name','text') + f('bankOneName','Account 1: account name','text') + f('bankOneNumber','Account 1: account number','text') + '</div>' +
        '<div class="grid-3">' + f('bankTwoBank','Account 2: bank name','text') + f('bankTwoName','Account 2: account name','text') + f('bankTwoNumber','Account 2: account number','text') + '</div></div>' +
        '<p class="form-error" id="rules-err" role="alert"></p><div class="sub-actions"><button type="submit" class="btn btn-solid">Save business rules</button></div></form></section>');
    document.getElementById('rules-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var fm = e.target, body = {};
      ['replayDays','downloadLimit','downloadDays','depositPercent','refundWindowDays','noticeDays','referralDiscountPercent','referrerRewardPercent','withdrawMinReferrals','certMinPercent','installmentMinPrice','installmentIntervalDays','installmentGraceDays','installmentDefaultDays','bankOneBank','bankOneName','bankOneNumber','bankTwoBank','bankTwoName','bankTwoNumber'].forEach(function (k) { body[k] = fv(fm, k); });
      body.allowResubmission = !!fm.elements.allowResubmission.checked;
      body.installmentsOn = !!fm.elements.installmentsOn.checked;
      try { await api('/api/staff/settings', { method: 'PUT', body: body }); toast('Business rules saved.'); }
      catch (ex) { document.getElementById('rules-err').textContent = ex.message; }
    });
  }

  /* ---------- Zoom student verification ---------- */
  var zoomRoster = [];
  var ZI = {
    video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/></svg>',
    badge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2h.01"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
    off: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M8 10.5h5"/></svg>'
  };
  function initials(name) {
    var p = String(name || '?').trim().split(/\s+/).filter(Boolean);
    return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
  }
  function countUp(el, to) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || to < 2) { el.textContent = to; return; }
    var t0 = performance.now(), dur = 900;
    (function tick(now) {
      var k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(to * e);
      if (k < 1) requestAnimationFrame(tick);
    })(t0);
  }
  async function renderZoomVerification() {
    crumb.textContent = 'Zoom Student Verification';
    var result = await api('/api/staff/zoom-verification');
    zoomRoster = result.students || [];
    var courseMap = new Map(zoomRoster.flatMap(function (r) { return r.courses.map(function (c) { return [c.id, c.title]; }); }));
    var stats = [
      { k: 'total', label: 'Students', icon: ZI.users, n: zoomRoster.length, tone: '' },
      { k: 'named', label: 'Zoom names registered', icon: ZI.video, n: zoomRoster.filter(function (r) { return !!r.zoomName; }).length, tone: '' },
      { k: 'ready', label: 'Ready to admit', icon: ZI.badge, n: zoomRoster.filter(function (r) { return r.zoomName && r.eligible && !r.duplicate; }).length, tone: 'good' },
      { k: 'dup', label: 'Duplicate names', icon: ZI.warn, n: zoomRoster.filter(function (r) { return r.duplicate; }).length, tone: 'warn' }
    ];
    setView(head('Academy', 'Zoom Student Verification', 'Compare the Zoom Waiting Room display name with paid, enrolled students. Names alone do not prove identity.') +
      '<div class="zv">' +
      '<section class="zv-hero" aria-label="Live class security"><div class="zv-orb" aria-hidden="true"></div>' +
        '<span class="zv-shield">' + ZI.badge + '</span>' +
        '<div><span class="zv-eyebrow">Live class security</span><h3>Check every name before you admit</h3>' +
        '<p>Open the Zoom Waiting Room, search for each participant here, and admit only students with an active enrollment.</p></div></section>' +
      '<div class="zv-stats">' + stats.map(function (s, i) {
        return '<div class="zv-stat ' + s.tone + '" style="--i:' + i + '"><span class="zv-sico">' + s.icon + '</span><div><b data-count="' + s.n + '">0</b><span>' + s.label + '</span></div></div>';
      }).join('') + '</div>' +
      '<section class="zv-panel"><div class="zv-tools">' +
        '<label class="zv-search">' + ZI.search + '<span class="sr-only">Search student or Zoom display name</span><input id="zoom-roster-search" type="search" placeholder="Search a student or Zoom display name" autocomplete="off"></label>' +
        '<label class="zv-select">' + ZI.book + '<span class="sr-only">Filter by course</span><select id="zoom-roster-course"><option value="">All courses</option>' +
          Array.from(courseMap.entries()).map(function (c) { return '<option value="' + esc(c[0]) + '">' + esc(c[1]) + '</option>'; }).join('') + '</select></label>' +
        '<button type="button" id="zoom-roster-export" class="zv-export">' + ZI.download + 'Export CSV</button></div>' +
        '<div class="zv-chips" role="group" aria-label="Filter by status">' +
          [['all', 'All'], ['ready', 'Ready to admit'], ['missing', 'No Zoom name'], ['dup', 'Duplicates'], ['noenroll', 'No enrollment']].map(function (c, i) {
            return '<button type="button" class="zv-chip' + (i === 0 ? ' on' : '') + '" data-f="' + c[0] + '" aria-pressed="' + (i === 0) + '">' + c[1] + '</button>'; }).join('') + '</div>' +
        '<p class="zv-summary" id="zoom-roster-summary" aria-live="polite"></p>' +
        '<div class="zv-table" role="table" aria-label="Zoom roster"><div class="zv-row zv-head" role="row"><span role="columnheader">Student</span><span role="columnheader">Zoom display name</span><span role="columnheader">Enrolled courses</span><span role="columnheader">Access</span></div>' +
        '<div id="zoom-roster-body" role="rowgroup"></div></div>' +
        '<p class="zv-note">' + ZI.badge + '<span>Zoom Free does not verify identities automatically. Check the correct course and use a private second check when a name is suspicious. Admission is managed inside Zoom.</span></p>' +
      '</section></div>');
    view.querySelectorAll('.zv-stat b[data-count]').forEach(function (b) { countUp(b, Number(b.getAttribute('data-count')) || 0); });

    var search = document.getElementById('zoom-roster-search'), filter = document.getElementById('zoom-roster-course'), status = 'all', visibleRoster = [];
    document.getElementById('zoom-roster-export').addEventListener('click', function () {
      var cells = [['Student', 'Zoom display name', 'Courses', 'Duplicate name', 'Active enrollment']].concat(visibleRoster.map(function (r) { return [r.name, r.zoomName || '', r.courses.map(function (c) { return c.title; }).join('; '), r.duplicate ? 'Yes' : 'No', r.eligible ? 'Yes' : 'No']; }));
      var csv = cells.map(function (row) { return row.map(function (value) { var v = String(value == null ? '' : value); if (/^[=+@\-\t\r]/.test(v)) v = '\'' + v; return '"' + v.replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
      var url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      var link = document.createElement('a'); link.href = url; link.download = 'debone-zoom-roster.csv'; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
    function paint() {
      var q = search.value.trim().toLocaleLowerCase(), courseId = filter.value;
      function eligibleFor(r) { return courseId ? r.courses.some(function (c) { return c.id === courseId; }) : r.eligible; }
      var rows = zoomRoster.filter(function (r) {
        if (courseId && !r.courses.some(function (c) { return c.id === courseId; })) return false;
        if (q && !(r.name + ' ' + r.zoomName).toLocaleLowerCase().includes(q)) return false;
        if (status === 'ready') return !!r.zoomName && eligibleFor(r) && !r.duplicate;
        if (status === 'missing') return !r.zoomName;
        if (status === 'dup') return !!r.duplicate;
        if (status === 'noenroll') return !eligibleFor(r);
        return true;
      });
      visibleRoster = rows;
      document.getElementById('zoom-roster-summary').textContent = rows.length + ' students shown · ' + rows.filter(function (r) { return !!r.zoomName; }).length + ' Zoom names registered';
      document.getElementById('zoom-roster-body').innerHTML = rows.length ? rows.map(function (r, i) {
        var ok = eligibleFor(r);
        return '<div class="zv-row" role="row" style="--i:' + Math.min(i, 14) + '">' +
          '<span class="zv-who" role="cell"><i class="zv-av" aria-hidden="true">' + esc(initials(r.name)) + '</i><b>' + esc(r.name) + '</b></span>' +
          '<span class="zv-zname" role="cell" data-label="Zoom name">' + (r.zoomName
            ? '<button type="button" class="zv-zn" data-copy="' + esc(r.zoomName) + '" title="Copy this name">' + ZI.video + '<span>' + esc(r.zoomName) + '</span>' + ZI.copy + '</button>'
            : '<span class="zv-missing">Not submitted</span>') +
            (r.duplicate ? '<span class="zv-tag warn">' + ZI.warn + 'Duplicate, verify</span>' : '') + '</span>' +
          '<span class="zv-courses" role="cell" data-label="Courses">' + (r.courses.length ? r.courses.map(function (c) { return '<em>' + esc(c.title) + '</em>'; }).join('') : '<span class="zv-missing">None</span>') + '</span>' +
          '<span role="cell" data-label="Access">' + (ok ? '<span class="zv-tag good">' + ZI.check + 'Active enrollment</span>' : '<span class="zv-tag off">' + ZI.off + 'No active enrollment</span>') + '</span></div>';
      }).join('') : '<div class="zv-empty">' + ZI.empty + '<b>No matching students</b><span>Try a different name, course or status.</span></div>';
    }
    search.addEventListener('input', paint); filter.addEventListener('change', paint);
    view.querySelector('.zv-chips').addEventListener('click', function (e) {
      var b = e.target.closest('.zv-chip'); if (!b) return;
      status = b.getAttribute('data-f');
      view.querySelectorAll('.zv-chip').forEach(function (x) { var on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
      paint();
    });
    document.getElementById('zoom-roster-body').addEventListener('click', function (e) {
      var b = e.target.closest('[data-copy]'); if (!b) return;
      var text = b.getAttribute('data-copy');
      var done = function () { b.classList.add('copied'); toast('Copied "' + text + '"'); setTimeout(function () { b.classList.remove('copied'); }, 1400); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { toast('Could not copy. Select the name and copy it.', 'err'); });
      else toast('Copy is not available in this browser.', 'err');
    });
    paint();
  }

  /* ---------- Router ---------- */
  function openSide(open) {
    side.classList.toggle('open', open); scrim.classList.toggle('show', open); burger.setAttribute('aria-expanded', String(open));
  }
  async function route(silent) {
    silent = silent === true;
    var parts = (location.hash || '#overview').replace(/^#/, '').split('/');
    var name = parts[0] || 'overview', arg = parts[1] ? decodeURIComponent(parts[1]) : null;
    if (!['overview', 'live', 'assignments', 'courses', 'users', 'payments', 'announce', 'newsletter', 'products', 'works', 'settings', 'setup', 'services', 'feedback', 'applications', 'webinars', 'reviews', 'certificates', 'digital', 'bundles', 'waitlist', 'bookings', 'refunds', 'reports', 'community', 'talent', 'challenges', 'referrals', 'rules', 'transfers', 'zoom-verification', 'pages', 'installments', 'enrol'].includes(name)) name = 'overview';
    document.querySelectorAll('.side-nav a[data-view]').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-view') === name);
    });
    if (!silent) openSide(false);
    try {
      if (name === 'overview') return await renderOverview();
      if (name === 'live') return await renderLive();
      if (name === 'zoom-verification') return await renderZoomVerification();
      if (name === 'assignments') return await renderAssignments();
      if (name === 'courses') return await renderCourses(arg);
      if (name === 'users') return await renderUsers();
      if (name === 'enrol') return await renderEnrol(arg);
      if (name === 'payments') return await renderPayments();
      if (name === 'announce') return renderAnnounce();
      if (name === 'newsletter') return await renderNewsletter();
      if (name === 'products') return await renderProducts();
      if (name === 'works') return await renderWorks();
      if (name === 'settings') return await renderSettings();
      if (name === 'setup') return await renderSetup();
      if (name === 'services') return await renderServices();
      if (name === 'pages') return await renderPageContent();
      if (name === 'feedback') return await renderFeedback();
      if (name === 'applications') return await renderApplications();
      if (name === 'webinars') return await renderWebinars();
      if (name === 'reviews') return await renderReviews();
      if (name === 'certificates') return await renderCertificates();
      if (name === 'digital') return await renderDigital();
      if (name === 'bundles') return await renderBundles();
      if (name === 'waitlist') return await renderWaitlist();
      if (name === 'bookings') return await renderBookings();
      if (name === 'refunds') return await renderRefunds();
      if (name === 'reports') return await renderReports();
      if (name === 'community') return await renderCommunityAdmin();
      if (name === 'talent') return await renderTalent();
      if (name === 'challenges') return await renderChallenges();
      if (name === 'referrals') return await renderReferrals();
      if (name === 'rules') return await renderRules();
      if (name === 'installments') return await renderInstallments();
      if (name === 'transfers') return await renderTransfers();
    } catch (e) { if (!silent) setView(head('Error', 'Something went wrong') + '<div class="empty-state">' + esc(e.message) + '</div>'); }
  }

  /* Live updates: when anything changes (a student pays, a setting is saved, another admin edits), redraw this view
     within a second. No page reload, no flicker, and never while you are typing or have unsaved edits. */
  var liveDirty = false, liveBusy = false, livePending = false;
  /* Keep the admin shell and current view intact. On the overview, refresh only
     the numeric summary cards instead of calling route(true), which rebuilt the page. */
  async function liveRefresh() {
    if (!me || (location.hash || '#overview').replace(/^#/, '').split('/')[0] !== 'overview') return;
    if (liveBusy) return;
    if (liveDirty || (window.DLive && DLive.busy())) { livePending = true; return; }
    if (window.DOverview && view.querySelector('#ov-root')) { DOverview.refreshAdmin(); return; }
    livePending = false; liveBusy = true;
    try {
      var o = await api('/api/staff/overview');
      var values = {
        'Students': o.students,
        'Instructors': o.instructors,
        'Courses': o.courses,
        'Live now': o.liveNow,
        'Need marking': o.pendingGrading,
        'Active enrolments': o.enrollments,
        'Revenue': naira(o.revenue)
      };
      view.querySelectorAll('.stat-card').forEach(function (card) {
        var label = card.querySelector('span');
        var value = label && values[label.textContent.trim()];
        if (value !== undefined) {
          var number = card.querySelector('b');
          if (number) number.textContent = typeof value === 'number' ? value.toLocaleString('en-US') : value;
        }
      });
    } catch (_) {} finally { liveBusy = false; }
  }
  function liveWatch() {
    view.addEventListener('input', function (e) { if (e.target.closest && e.target.closest('form')) liveDirty = true; }, true);
    view.addEventListener('change', function (e) { if (e.target.closest && e.target.closest('form')) liveDirty = true; }, true);
    view.addEventListener('submit', function () { liveDirty = false; }, true);
    window.addEventListener('hashchange', function () { liveDirty = false; livePending = false; });
    document.addEventListener('focusout', function () { if (livePending) setTimeout(function () { if (livePending) liveRefresh(); }, 350); });
    window.addEventListener('debone:refresh', liveRefresh);
    window.addEventListener('debone:notice', function () { setTimeout(liveRefresh, 300); });
  }

  async function boot() {
    try {
      me = (await api('/api/staff/me')).user;
    } catch (e) {
      setView(head('Restricted', 'Admin access only') + '<div class="empty-state">Log in with an instructor or admin account on the <a href="/staff-login">staff login page</a>.</div>');
      return;
    }
    document.getElementById('me-name').textContent = me.name;
    document.getElementById('me-email').textContent = me.email;
    document.getElementById('role-tag').textContent = isAdmin() ? 'Administrator' : 'Instructor';
    if (!isAdmin()) document.querySelectorAll('.admin-only').forEach(function (a) { a.classList.add('hidden-role'); });
    burger.addEventListener('click', function () { openSide(!side.classList.contains('open')); });
    scrim.addEventListener('click', function () { openSide(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') openSide(false); });
    var _lo = document.getElementById('logout'); if (_lo) _lo.addEventListener('click', async function () {
      try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch (e) { /* ignore */ }
      location.replace('/login');
    });
    window.addEventListener('hashchange', function () { route(); });
    liveWatch();
    if (!location.hash) history.replaceState(null, '', 'admin.html#overview');
    route();
  }
  boot();
})();
