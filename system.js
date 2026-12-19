/* ============================================================
   بيت الشفاء — سيستم العيادة (محلي بالكامل، IndexedDB)
   لا يحتاج نت. البيانات على الجهاز، والنسخ الاحتياطي ملف JSON.
   ============================================================ */
(function () {
  'use strict';

  var DB_NAME = 'bayt_clinic';
  var DB_VER = 1;
  var db = null;

  /* ---------- أدوات ---------- */
  function $(id) { return document.getElementById(id); }
  function ar(n) { return String(n); }
  function money(n) { return ar((Math.round((+n || 0) * 100) / 100).toLocaleString('en-US')); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function todayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2);
  }
  function nowStamp() {
    var d = new Date();
    return todayKey(d) + ' ' + pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* تطبيع عربي للبحث: أإآ→ا، ى→ي، ة→ه، ؤ→و، ئ→ي، شيل التشكيل والتطويل */
  function normAr(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  window.addEventListener('error', function (e) { document.title = 'ERR ' + (e.message || 'unknown'); });

  /* ---------- قاعدة البيانات ---------- */
  function openDB() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = function (e) {
        var d = e.target.result;
        if (!d.objectStoreNames.contains('patients')) {
          var p = d.createObjectStore('patients', { keyPath: 'id' });
          p.createIndex('code', 'code', { unique: true });
          p.createIndex('nameKey', 'nameKey', { unique: false });
          p.createIndex('phone', 'phone', { unique: false });
        }
        if (!d.objectStoreNames.contains('visits')) {
          var v = d.createObjectStore('visits', { keyPath: 'id' });
          v.createIndex('patientId', 'patientId', { unique: false });
          v.createIndex('date', 'date', { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
      };
      req.onsuccess = function () { db = req.result; resolve(db); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(store, mode) { return db.transaction(store, mode || 'readonly').objectStore(store); }
  function reqP(r) {
    return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; });
  }
  function getAll(store) { return reqP(tx(store).getAll()); }
  function put(store, obj) { return reqP(tx(store, 'readwrite').put(obj)); }
  function del(store, key) { return reqP(tx(store, 'readwrite').delete(key)); }

  /* عدّاد متفرد — داخل نفس الـ transaction عشان ميتكررش */
  function nextSeq(name) {
    return new Promise(function (resolve, reject) {
      var t = db.transaction('meta', 'readwrite');
      var s = t.objectStore('meta');
      var g = s.get(name);
      var val = 1;
      g.onsuccess = function () {
        val = (g.result && g.result.v ? g.result.v : 0) + 1;
        s.put({ k: name, v: val });
      };
      t.oncomplete = function () { resolve(val); };
      t.onerror = function () { reject(t.error); };
    });
  }

  /* ---------- المرضى ---------- */
  function makePatient(data) {
    return nextSeq('patientSeq').then(function (n) {
      var p = {
        id: 'pt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        code: 'P-' + pad(n, 5),
        name: data.name,
        nameKey: normAr(data.name),
        phone: (data.phone || '').replace(/\D/g, ''),
        age: data.age || '',
        address: data.address || '',
        notes: data.notes || '',
        createdAt: nowStamp(),
        firstVisit: '',
        lastVisit: '',
        visitsCount: 0
      };
      return put('patients', p).then(function () { return p; });
    });
  }

  function getPatientByCode(code) {
    return reqP(tx('patients').index('code').get(String(code || '').trim().toUpperCase()));
  }
  function getPatientById(id) { return reqP(tx('patients').get(id)); }

  function searchPatients(q) {
    var key = normAr(q);
    if (!key) return Promise.resolve([]);
    return getAll('patients').then(function (all) {
      var digits = String(q || '').replace(/\D/g, '');
      return all.filter(function (p) {
        if (p.nameKey.indexOf(key) >= 0) return true;
        if (digits.length >= 4 && p.phone && p.phone.indexOf(digits) >= 0) return true;
        if (String(p.code).toUpperCase() === String(q).trim().toUpperCase()) return true;
        return false;
      }).sort(function (a, b) {
        /* اللي بيبدأ بالكلمة الأول */
        var ab = a.nameKey.indexOf(key) === 0 ? 0 : 1, bb = b.nameKey.indexOf(key) === 0 ? 0 : 1;
        if (ab !== bb) return ab - bb;
        return (b.lastVisit || '').localeCompare(a.lastVisit || '');
      }).slice(0, 30);
    });
  }

  /* ---------- الزيارات ---------- */
  function addVisit(patient, data) {
    var price = +data.price || 0, paid = +data.paid || 0;
    var v = {
      id: 'v_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      patientId: patient.id,
      patientCode: patient.code,
      name: patient.name,
      service: data.service,
      price: price,
      paid: paid,
      due: Math.max(0, price - paid),
      method: data.method,
      date: todayKey(),
      at: nowStamp(),
      bookingId: data.bookingId || ''
    };
    return put('visits', v).then(function () {
      patient.visitsCount = (+patient.visitsCount || 0) + 1;
      patient.lastVisit = v.date;
      if (!patient.firstVisit) patient.firstVisit = v.date;
      return put('patients', patient);
    }).then(function () { return v; });
  }

  function visitsByDate(dateKey) {
    return getAll('visits').then(function (all) {
      return all.filter(function (v) { return v.date === dateKey; })
        .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    });
  }
  function visitsByPatient(pid) {
    return getAll('visits').then(function (all) {
      return all.filter(function (v) { return v.patientId === pid; })
        .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    });
  }

  /* ---------- الواجهة ---------- */
  var state = { patient: null, lastVisit: null };

  function applyHash() {
    var h = (location.hash || '').replace('#', '');
    if (h === 'search') setTab('Search');
    else if (h === 'today') setTab('Today');
    else if (h === 'data') setTab('Data');
    else if (h === 'new') setTab('New');
  }

  function setTab(which) {
    ['New', 'Search', 'Today', 'Data'].forEach(function (k) {
      $('pane' + k).hidden = (k !== which);
      $('tab' + k).classList.toggle('on', k === which);
    });
    if (which === 'Today') renderToday();
    if (which === 'Data') renderDataStats();
  }

  function patientLine(p) {
    return '<tr class="hit" data-id="' + esc(p.id) + '">' +
      '<td><span class="pill">' + esc(p.code) + '</span></td>' +
      '<td>' + esc(p.name) + '<div class="muted">' + esc(p.phone || '—') + '</div></td>' +
      '<td class="muted">' + esc(p.lastVisit || '—') + '</td>' +
      '<td class="muted">' + ar(p.visitsCount || 0) + '</td></tr>';
  }

  function showResults(container, list, onPick) {
    if (!list.length) { container.innerHTML = '<p class="muted">مفيش نتايج.</p>'; return; }
    container.innerHTML = '<table><thead><tr><th>الكود</th><th>الاسم</th><th>آخر زيارة</th><th>زيارات</th></tr></thead><tbody>' +
      list.map(patientLine).join('') + '</tbody></table>';
    Array.prototype.forEach.call(container.querySelectorAll('tr.hit'), function (tr) {
      tr.addEventListener('click', function () { onPick(tr.getAttribute('data-id')); });
    });
  }

  function pickPatient(id) {
    getPatientById(id).then(function (p) {
      if (!p) return;
      state.patient = p;
      $('pCode').value = p.code;
      $('pName').value = '';
      $('searchResults').innerHTML = '';
      $('patientCard').innerHTML =
        '<div class="card" style="margin:0;background:#f3fbfa">' +
        '<div class="row"><div><strong>' + esc(p.name) + '</strong><div class="muted">' + esc(p.code) + ' · ' + esc(p.phone || 'بدون تليفون') + '</div></div>' +
        '<div class="muted">زيارات: ' + ar(p.visitsCount || 0) + ' · آخر زيارة: ' + esc(p.lastVisit || '—') + '</div></div></div>';
      $('receiptCard').hidden = true;
      $('pickHint').hidden = true;
      $('saveVisit').disabled = false;
      updateDue();
      $('vService').focus();
    });
  }

  function clearPatient() {
    state.patient = null;
    $('patientCard').innerHTML = '';
    if ($('pickHint')) $('pickHint').hidden = false;
    if ($('saveVisit')) $('saveVisit').disabled = true;
  }

  function updateDue() {
    var price = +$('vPrice').value || 0, paid = +$('vPaid').value || 0;
    $('dueLine').textContent = 'المتبقي: ' + money(Math.max(0, price - paid)) + ' ج.م';
  }

  function saveVisit() {
    var err = $('visitErr');
    err.hidden = true;
    if (!state.patient) { err.textContent = 'اختار المريض الأول.'; err.hidden = false; return; }
    addVisit(state.patient, {
      service: $('vService').value,
      price: $('vPrice').value,
      paid: $('vPaid').value,
      method: $('vMethod').value
    }).then(function (v) {
      state.lastVisit = v;
      renderReceipt(v, state.patient);
      $('receiptCard').hidden = false;
      refreshCount();
    }).catch(function (e) {
      err.textContent = 'حصل خطأ في الحفظ: ' + e;
      err.hidden = false;
    });
  }

  function renderReceipt(v, p) {
    $('receiptBox').innerHTML =
      '<div class="r-head">عيادة بيت الشفاء</div>' +
      '<div class="r-head" style="font-size:.8rem;font-weight:700">د. هشام أحمد عبدالنعيم</div>' +
      '<div class="r-sep"></div>' +
      '<div class="r-row"><span>التاريخ</span><span>' + esc(v.at) + '</span></div>' +
      '<div class="r-row"><span>كود المريض</span><span>' + esc(p.code) + '</span></div>' +
      '<div class="r-row"><span>الاسم</span><span>' + esc(p.name) + '</span></div>' +
      '<div class="r-sep"></div>' +
      '<div class="r-row"><span>الخدمة</span><span>' + esc(v.service) + '</span></div>' +
      '<div class="r-row"><span>السعر</span><span>' + money(v.price) + ' ج.م</span></div>' +
      '<div class="r-row"><span>المدفوع</span><span>' + money(v.paid) + ' ج.م</span></div>' +
      '<div class="r-row"><span>المتبقي</span><span>' + money(v.due) + ' ج.م</span></div>' +
      '<div class="r-row"><span>طريقة الدفع</span><span>' + esc(v.method) + '</span></div>' +
      '<div class="r-sep"></div>' +
      '<div class="r-head" style="font-size:.8rem">شكرًا — نتمنى لك الشفاء</div>';
  }

  function renderToday() {
    var d = $('tDate').value || todayKey();
    visitsByDate(d).then(function (list) {
      var sum = 0, paid = 0;
      list.forEach(function (v) { sum += +v.price || 0; paid += +v.paid || 0; });
      $('todayStats').innerHTML = 'عدد الكشوف: <strong>' + ar(list.length) + '</strong> · إجمالي: <strong>' +
        money(sum) + ' ج.م</strong> · محصّل: <strong>' + money(paid) + ' ج.م</strong> · متبقي: <strong>' + money(sum - paid) + ' ج.م</strong>';
      if (!list.length) { $('todayList').innerHTML = '<p class="muted">مفيش كشوف في اليوم ده.</p>'; return; }
      $('todayList').innerHTML = '<table><thead><tr><th>الوقت</th><th>الكود</th><th>الاسم</th><th>الخدمة</th><th>السعر</th><th>المدفوع</th><th>المتبقي</th></tr></thead><tbody>' +
        list.map(function (v) {
          return '<tr><td class="muted">' + esc(String(v.at).slice(11)) + '</td><td><span class="pill">' + esc(v.patientCode) + '</span></td>' +
            '<td>' + esc(v.name) + '</td><td>' + esc(v.service) + '</td><td>' + money(v.price) + '</td><td>' + money(v.paid) + '</td><td>' + money(v.due) + '</td></tr>';
        }).join('') + '</tbody></table>';
    });
  }

  function renderDataStats() {
    Promise.all([getAll('patients'), getAll('visits')]).then(function (r) {
      $('dataStats').innerHTML = 'المرضى: <strong>' + ar(r[0].length) + '</strong> · الزيارات: <strong>' + ar(r[1].length) + '</strong>';
      $('countBadge').textContent = ar(r[0].length) + ' مريض';
    });
  }
  function refreshCount() { renderDataStats(); }

  /* ---------- نسخ احتياطي ---------- */
  function exportAll() {
    Promise.all([getAll('patients'), getAll('visits'), getAll('meta')]).then(function (r) {
      var data = { app: 'bayt-clinic', version: 1, exportedAt: nowStamp(), patients: r[0], visits: r[1], meta: r[2] };
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bayt-clinic-backup-' + todayKey() + '.json';
      document.body.appendChild(a); a.click(); a.remove();
    });
  }

  function importAll(file) {
    var fr = new FileReader();
    fr.onload = function () {
      var data;
      try { data = JSON.parse(fr.result); } catch (e) { $('importInfo').textContent = 'الملف مش JSON صالح.'; return; }
      if (!data || data.app !== 'bayt-clinic') { $('importInfo').textContent = 'الملف ده مش نسخة من السيستم.'; return; }
      var t = db.transaction(['patients', 'visits', 'meta'], 'readwrite');
      var ps = t.objectStore('patients'), vs = t.objectStore('visits'), ms = t.objectStore('meta');
      (data.patients || []).forEach(function (p) { ps.put(p); });
      (data.visits || []).forEach(function (v) { vs.put(v); });
      (data.meta || []).forEach(function (m) {
        var g = ms.get(m.k);
        g.onsuccess = function () {
          if (!g.result || (g.result.v || 0) < (m.v || 0)) ms.put(m);
        };
      });
      t.oncomplete = function () {
        $('importInfo').textContent = 'اتضاف: ' + ar((data.patients || []).length) + ' مريض و' + ar((data.visits || []).length) + ' زيارة.';
        renderDataStats();
      };
      t.onerror = function () { $('importInfo').textContent = 'حصل خطأ في الاستيراد.'; };
    };
    fr.readAsText(file);
  }

  function wipeAll() {
    if (!confirm('هل أنت متأكد؟ ده هيمسح كل المرضى والزيارات من الجهاز. خد نسخة احتياطية الأول.')) return;
    var t = db.transaction(['patients', 'visits', 'meta'], 'readwrite');
    t.objectStore('patients').clear();
    t.objectStore('visits').clear();
    t.objectStore('meta').clear();
    t.oncomplete = function () { renderDataStats(); alert('اتمسح كله.'); };
  }

  /* ---------- ربط الأحداث ---------- */
  function bind() {
    $('tabNew').onclick = function () { setTab('New'); };
    $('tabSearch').onclick = function () { setTab('Search'); };
    $('tabToday').onclick = function () { setTab('Today'); };
    $('tabData').onclick = function () { setTab('Data'); };

    var timer = null;
    $('pName').addEventListener('input', function () {
      clearTimeout(timer);
      var q = this.value;
      if (normAr(q).length < 2) { $('searchResults').innerHTML = ''; return; }
      timer = setTimeout(function () {
        searchPatients(q).then(function (list) {
          if (!list.length) {
            $('searchResults').innerHTML = '<p class="muted">مفيش مريض بالاسم ده — <button class="ghost" id="addNewBtn">أضِف مريض جديد</button></p>';
            var b = $('addNewBtn'); if (b) b.onclick = function () { addPatientFlow(q); };
            return;
          }
          showResults($('searchResults'), list, pickPatient);
        });
      }, 180);
    });

    $('pCode').addEventListener('change', function () {
      var c = this.value.trim();
      if (!c) { clearPatient(); return; }
      getPatientByCode(c).then(function (p) {
        if (!p) { $('patientCard').innerHTML = '<p class="err">مفيش مريض بالكود ده.</p>'; $('visitCard').hidden = true; state.patient = null; return; }
        pickPatient(p.id);
      });
    });

    $('vPrice').addEventListener('input', updateDue);
    $('vPaid').addEventListener('input', updateDue);
    $('saveVisit').onclick = saveVisit;
    $('resetVisit').onclick = function () { clearPatient(); $('pCode').value = ''; $('pName').value = ''; $('searchResults').innerHTML = ''; };
    $('printBtn').onclick = function () { window.print(); };
    $('newVisitBtn').onclick = function () {
      $('receiptCard').hidden = true; clearPatient();
      $('pCode').value = ''; $('pName').value = ''; $('vPrice').value = 100; $('vPaid').value = 100; updateDue();
      $('pName').focus();
    };

    var stimer = null;
    $('sQuery').addEventListener('input', function () {
      clearTimeout(stimer);
      var q = this.value;
      if (normAr(q).length < 2) { $('sResults').innerHTML = ''; $('sPatientCard').hidden = true; return; }
      stimer = setTimeout(function () {
        searchPatients(q).then(function (list) {
          showResults($('sResults'), list, showPatientCard);
        });
      }, 180);
    });

    $('tDate').value = todayKey();
    $('tRefresh').onclick = renderToday;
    $('tDate').onchange = renderToday;

    $('exportBtn').onclick = exportAll;
    $('importBtn').onclick = function () { $('importFile').click(); };
    $('importFile').onchange = function () { if (this.files && this.files[0]) importAll(this.files[0]); };
    $('wipeBtn').onclick = wipeAll;

    window.addEventListener('online', function () { $('netBadge').textContent = 'أونلاين'; $('netBadge').classList.remove('off'); });
    window.addEventListener('offline', function () { $('netBadge').textContent = 'من غير نت'; $('netBadge').classList.add('off'); });
    if (!navigator.onLine) { $('netBadge').textContent = 'من غير نت'; $('netBadge').classList.add('off'); }
  }

  function addPatientFlow(prefillName) {
    var name = prompt('اسم المريض (رباعي)', prefillName || '');
    if (!name) return;
    var phone = prompt('التليفون (اختياري)', '') || '';
    var age = prompt('السن (اختياري)', '') || '';
    var address = prompt('العنوان (اختياري)', '') || '';
    makePatient({ name: name, phone: phone, age: age, address: address }).then(function (p) {
      pickPatient(p.id);
      renderDataStats();
    });
  }

  function showPatientCard(id) {
    getPatientById(id).then(function (p) {
      if (!p) return;
      visitsByPatient(p.id).then(function (vs) {
        var box = $('sPatientCard');
        box.hidden = false;
        box.innerHTML = '<h2>' + esc(p.name) + ' <span class="pill">' + esc(p.code) + '</span></h2>' +
          '<p class="muted">' + esc(p.phone || 'بدون تليفون') + ' · السن: ' + esc(p.age || '—') + ' · العنوان: ' + esc(p.address || '—') + '</p>' +
          '<p class="muted">أول زيارة: ' + esc(p.firstVisit || '—') + ' · آخر زيارة: ' + esc(p.lastVisit || '—') + ' · عدد الزيارات: ' + ar(p.visitsCount || 0) + '</p>' +
          (vs.length ? '<table><thead><tr><th>التاريخ</th><th>الخدمة</th><th>السعر</th><th>المدفوع</th><th>المتبقي</th></tr></thead><tbody>' +
            vs.map(function (v) {
              return '<tr><td class="muted">' + esc(v.at) + '</td><td>' + esc(v.service) + '</td><td>' + money(v.price) + '</td><td>' + money(v.paid) + '</td><td>' + money(v.due) + '</td></tr>';
            }).join('') + '</tbody></table>' : '<p class="muted">مفيش زيارات مسجلة.</p>') +
          '<div class="row" style="margin-top:10px"><button class="primary" id="startVisitBtn">ابدأ كشف للمريض ده</button></div>';
        $('startVisitBtn').onclick = function () { setTab('New'); pickPatient(p.id); };
      });
    });
  }

  /* ---------- كلمة السر ---------- */
  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function sha256(text) {
    var enc = new TextEncoder().encode(text);
    return crypto.subtle.digest('SHA-256', enc).then(hex);
  }
  function getMeta(k) { return reqP(tx('meta').get(k)); }
  function setMeta(k, v) { return put('meta', { k: k, v: v }); }

  function hashPass(pass, salt) { return sha256('bayt|' + salt + '|' + pass); }

  function showLock(mode) {
    $('lockBox').hidden = false;
    $('lockErr').hidden = true;
    $('lockPass').value = '';
    $('lockPass2').value = '';
    if (mode === 'setup') {
      $('lockTitle').textContent = 'أول مرة — اعمل كلمة سر';
      $('lockSub').textContent = 'كلمة السر دي هتقفل السيستم على الجهاز ده. خد بالك منها.';
      $('lockPass2Wrap').hidden = false;
      $('lockGo').textContent = 'حفظ وابدأ';
      $('lockHint').textContent = 'بتتخزن مشفّرة (SHA-256) على الجهاز بس، ومحدش يقدر يقراها.';
    } else {
      $('lockTitle').textContent = 'سيستم العيادة — بيت الشفاء';
      $('lockSub').textContent = 'اكتب كلمة السر للدخول.';
      $('lockPass2Wrap').hidden = true;
      $('lockGo').textContent = 'دخول';
      $('lockHint').textContent = 'لو نسيتها: مفيش استرجاع — لازم تمسح بيانات الجهاز وترجع من نسخة احتياطية.';
    }
    setTimeout(function () { try { $('lockPass').focus(); } catch (e) {} }, 120);
  }

  var FAILS = 0;

  function tryUnlock() {
    var pass = $('lockPass').value || '';
    var err = $('lockErr');
    err.hidden = true;
    getMeta('passHash').then(function (rec) {
      if (!rec || !rec.v) {
        /* أول مرة */
        var p2 = $('lockPass2').value || '';
        if (pass.length < 6) { err.textContent = 'كلمة السر لازم ٦ حروف/أرقام على الأقل.'; err.hidden = false; return; }
        if (pass !== p2) { err.textContent = 'التأكيد مش مطابق.'; err.hidden = false; return; }
        var salt = hex(crypto.getRandomValues(new Uint8Array(8)));
        hashPass(pass, salt).then(function (h) {
          Promise.all([setMeta('passSalt', salt), setMeta('passHash', h)]).then(function () {
            $('lockBox').hidden = true;
            startApp();
          });
        });
      } else {
        getMeta('passSalt').then(function (sr) {
          hashPass(pass, (sr && sr.v) || '').then(function (h) {
            if (h === rec.v) {
              FAILS = 0;
              $('lockBox').hidden = true;
              startApp();
            } else {
              FAILS++;
              err.textContent = FAILS >= 5 ? 'محاولات كتير — استنى شوية وبعدين جرّب تاني.' : 'كلمة السر غلط.';
              err.hidden = false;
              if (FAILS >= 5) {
                $('lockGo').disabled = true;
                setTimeout(function () { FAILS = 0; $('lockGo').disabled = false; }, 60000);
              }
            }
          });
        });
      }
    });
  }

  function lockNow() {
    location.reload();
  }

  /* ---------- تشغيل ---------- */
  openDB().then(function () {
    $('lockGo').onclick = tryUnlock;
    $('lockPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryUnlock(); });
    $('lockPass2').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryUnlock(); });
    $('lockNow').onclick = lockNow;
    return getMeta('passHash').then(function (rec) { showLock(rec && rec.v ? 'login' : 'setup'); });
  });

  function startApp() {
    bind();
    if ($('saveVisit')) $('saveVisit').disabled = true;
    applyHash();
    window.addEventListener('hashchange', applyHash);
    updateDue();
    renderDataStats();
    if (navigator.storage && navigator.storage.persist) { navigator.storage.persist().catch(function () {}); }
    if ('serviceWorker' in navigator) { navigator.serviceWorker.register('sw.js').catch(function () {}); }
  }
})();
