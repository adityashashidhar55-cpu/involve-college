// Involve College shared helpers
window.IC = (function () {
  const FN = 'https://exotwhyhdagdfrptxtzg.supabase.co/functions/v1/college-exam';
  const ANON = 'sb_publishable_U4qsVr9_mj9ybIK6S4yMHA_nhvJJ5qg';
  async function api(action, body) {
    const r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON }, body: JSON.stringify(Object.assign({ action }, body || {})) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const err = new Error(j.error || (r.status === 404 ? 'That college code was not recognised.' : 'Something went wrong. Try again.')); err.status = r.status; err.data = j; throw err; }
    return j;
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // light markdown: tables, bold, line breaks. Maths is left for KaTeX.
  function md(s) {
    if (s == null) return '';
    const lines = String(s).split(/\n/); const out = []; let tbl = [];
    const flush = () => {
      if (!tbl.length) return;
      const rows = tbl.filter((l) => !/^[\s|:\-]+$/.test(l));
      let h = '<table class="mdt">';
      rows.forEach((l, i) => { const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|'); h += '<tr>' + cells.map((c) => (i === 0 ? '<th>' : '<td>') + inline(c.trim()) + (i === 0 ? '</th>' : '</td>')).join('') + '</tr>'; });
      out.push(h + '</table>'); tbl = [];
    };
    for (const l of lines) { if (/^\s*\|/.test(l)) { tbl.push(l); continue; } flush(); out.push(inline(l)); }
    flush();
    return out.join('<br>').replace(/(<\/table>)<br>/g, '$1').replace(/<br>(<table)/g, '$1');
  }
  function inline(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>'); }
  function maths(el) {
    if (window.renderMathInElement) {
      try { window.renderMathInElement(el, { delimiters: [{ left: '\\(', right: '\\)', display: false }, { left: '\\[', right: '\\]', display: true }, { left: '$$', right: '$$', display: true }], throwOnError: false }); } catch (e) {}
    }
  }
  const fmt = (sec) => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':'); };
  const qs = (k) => new URLSearchParams(location.search).get(k);
  const store = { get: (k) => { try { return JSON.parse(localStorage.getItem('ic_' + k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem('ic_' + k, JSON.stringify(v)); } catch (e) {} } };
  const LETTERS = ['A', 'B', 'C', 'D'];
  const TYPE_LABEL = { scq: 'Single correct', mcq: 'One or more correct', nat: 'Numerical value', match: 'Matching list', para: 'Paragraph', cat3: 'One or more correct' };
  function ansText(item, v) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return 'Not answered';
    if (item.type === 'nat' || item.type === 'para') return String(v);
    const a = Array.isArray(v) ? v : [v];
    return a.map((x) => '(' + (Number(x) + 1) + ')').join(', ');
  }
  return { api, esc, md, maths, fmt, qs, store, LETTERS, TYPE_LABEL, ansText };
})();
