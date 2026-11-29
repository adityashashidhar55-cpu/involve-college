// college-exam: Involve College mock-test engine.
// Public actions: catalogue, chapters. Everything else needs a college access code (public.college_access).
// Answer keys never leave the server before a paper is submitted. The clock runs on the server.
// Attempts can be linked to an Involve ID (the Supabase auth user id shared with Involve Resume).
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const J = (o: any, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });
const NF = () => J({ error: 'not found' }, 404);
const GRACE = 30; // seconds of network grace after the clock ends

async function access(code: any) {
  if (typeof code !== 'string' || !code.trim() || code.length > 64) return null;
  const { data } = await sb.from('college_access').select('code,college,city,active,expires_at,seats,exams,admin_key').eq('code', code.trim().toUpperCase()).maybeSingle();
  if (!data || !data.active) return null;
  if (data.expires_at && new Date(data.expires_at) < new Date()) return null;
  return data;
}
async function involveId(token: any) {
  if (typeof token !== 'string' || token.length < 20) return null;
  try { const { data } = await sb.auth.getUser(token); return data?.user?.id || null; } catch { return null; }
}
async function exam(id: string) {
  const { data } = await sb.from('college_exams').select('*').eq('id', id).maybeSingle();
  return data;
}
const paperOf = (ex: any, p: string) => (ex.pattern?.papers || []).find((x: any) => x.id === p);
async function questions(examId: string, mock: number, paper: string) {
  const { data } = await sb.from('college_questions').select('*').eq('exam_id', examId).eq('mock', mock).eq('paper', paper).eq('verified', true).order('section').order('pos');
  return data || [];
}
function expected(pp: any) { let n = 0; for (const s of pp.sections || []) for (const pt of s.parts || []) n += Number(pt.count) || 0; return n; }
function partOf(sec: any, pos: number) { let start = 0; for (const pt of sec.parts) { if (pos < start + pt.count) return pt; start += pt.count; } return sec.parts[sec.parts.length - 1]; }
// ordered list of questions with the part rules attached
function layout(pp: any, qs: any[], withBonus = false) {
  const out: any[] = []; let n = 0;
  for (const sec of pp.sections) {
    if (sec.bonus && !withBonus) continue;
    const mine = qs.filter((q) => q.section === sec.id).sort((a, b) => a.pos - b.pos);
    for (const q of mine) { n++; const pt = partOf(sec, q.pos); out.push({ n, sec, pt, q }); }
  }
  return out;
}
const pub = (x: any) => ({ n: x.n, id: x.q.id, section: x.sec.id, subject: x.q.subject, part: x.pt.key, type: x.q.qtype, marks: Number(x.pt.marks), neg: Number(x.pt.neg || 0), para: x.q.para || null, q: x.q.q, opts: x.q.opts || null });

// ---- marking ----
const arr = (v: any) => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]).map((x: any) => Number(x)).filter((x: number) => Number.isInteger(x)).sort((a: number, b: number) => a - b);
function mark(type: string, pt: any, key: any, tol: number, a: any) {
  const M = Number(pt.marks), N = Number(pt.neg || 0);
  const blank = a === undefined || a === null || a === '' || (Array.isArray(a) && a.length === 0);
  if (blank) return { att: false, ok: false, score: 0 };
  if (type === 'mcq' || type === 'cat3') {
    const C = arr(key), S = arr(a); if (!S.length) return { att: false, ok: false, score: 0 };
    const wrong = S.some((x) => !C.includes(x));
    if (type === 'cat3') { if (wrong) return { att: true, ok: false, score: 0 }; const sc = Math.round((M * S.length / C.length) * 100) / 100; return { att: true, ok: S.length === C.length, partial: S.length < C.length, score: sc }; }
    if (wrong) return { att: true, ok: false, score: -N };
    if (S.length === C.length) return { att: true, ok: true, score: M };
    return { att: true, ok: false, partial: true, score: S.length }; // JEE Advanced partial: +1 per correct option chosen when no wrong option is chosen
  }
  if (type === 'nat' || type === 'para') {
    const v = Number(String(a).trim()); if (!isFinite(v)) return { att: true, ok: false, score: -N };
    const ok = Math.abs(v - Number(key)) <= Math.max(Number(tol) || 0, 1e-6);
    return { att: true, ok, score: ok ? M : -N };
  }
  const ok = Number(a) === Number(key);
  return { att: true, ok, score: ok ? M : -N };
}

function grade(ex: any, pp: any, qs: any[], answers: any, times: any, statuses: any, withBonus = false) {
  const L = layout(pp, qs, withBonus);
  const items: any[] = []; const bySub: any = {}; const byCh: any = {}; const byDiff: any = {};
  let total = 0, max = 0, negLost = 0, partialGain = 0;
  for (const x of L) {
    const a = answers[String(x.q.id)];
    const tol = Number(x.q.solver?.tol || 0);
    const r: any = mark(x.q.qtype, x.pt, x.q.answer, tol, a);
    const t = Math.round(Number(times[String(x.q.id)] || 0));
    total += r.score; max += Number(x.pt.marks);
    if (r.score < 0) negLost += -r.score;
    if (r.partial) partialGain += r.score;
    const s = bySub[x.q.subject] ||= { subject: x.q.subject, score: 0, max: 0, correct: 0, wrong: 0, partial: 0, skipped: 0, time: 0, n: 0 };
    s.score += r.score; s.max += Number(x.pt.marks); s.n++; s.time += t;
    if (r.ok) s.correct++; else if (r.partial) s.partial++; else if (r.att) s.wrong++; else s.skipped++;
    const ck = x.q.subject + ' | ' + (x.q.chapter || 'General');
    const c = byCh[ck] ||= { subject: x.q.subject, chapter: x.q.chapter || 'General', n: 0, correct: 0, wrong: 0, skipped: 0, score: 0, max: 0 };
    c.n++; c.score += r.score; c.max += Number(x.pt.marks); if (r.ok) c.correct++; else if (r.att && !r.partial) c.wrong++; else if (!r.att) c.skipped++;
    const d = byDiff[x.q.difficulty || 'medium'] ||= { n: 0, correct: 0, wrong: 0, skipped: 0 };
    d.n++; if (r.ok) d.correct++; else if (r.att) d.wrong++; else d.skipped++;
    const ideal = Number(x.q.ideal_sec || 0);
    let pace = null as any;
    if (t > 0 && ideal > 0) pace = t > ideal * 1.8 ? 'slow' : t < ideal * 0.35 && r.att && !r.ok ? 'rushed' : 'ok';
    items.push({ n: x.n, id: x.q.id, subject: x.q.subject, section: x.sec.id, part: x.pt.key, type: x.q.qtype, marks: Number(x.pt.marks), neg: Number(x.pt.neg || 0),
      chapter: x.q.chapter, concept: x.q.concept, difficulty: x.q.difficulty, para: x.q.para, q: x.q.q, opts: x.q.opts, key: x.q.answer, tol,
      your: a === undefined ? null : a, attempted: r.att, ok: r.ok, partial: !!r.partial, score: r.score, time: t, ideal, pace,
      status: statuses[String(x.q.id)] || 'not_visited', solution: x.q.solution, shortcut: x.q.shortcut, mistake: x.q.mistake, methods: x.q.methods || null });
  }
  const chapters = Object.values(byCh).map((c: any) => ({ ...c, acc: c.n ? Math.round((c.correct / c.n) * 100) : 0 }));
  const weak = chapters.filter((c: any) => c.wrong + c.skipped > 0).sort((a: any, b: any) => (a.score / a.max) - (b.score / b.max)).slice(0, 8);
  const strong = chapters.filter((c: any) => c.correct === c.n && c.n > 0).slice(0, 8);
  const att = items.filter((i) => i.attempted).length, cor = items.filter((i) => i.ok).length;
  const slowEasy = items.filter((i) => i.pace === 'slow' && i.difficulty === 'easy').length;
  const rushed = items.filter((i) => i.pace === 'rushed').length;
  const guessCost = items.filter((i) => i.attempted && !i.ok && !i.partial && i.neg > 0).reduce((s, i) => s + i.neg, 0);
  const advice: string[] = [];
  if (ex.pattern?.papers && items.some((i) => i.neg > 0) && guessCost >= 8) advice.push(`Wrong answers cost you ${guessCost} marks. On questions where you cannot remove at least two options, leaving it blank was the better call.`);
  if (items.every((i) => i.neg === 0) && items.some((i) => !i.attempted)) advice.push(`There is no negative marking here, and you left ${items.filter((i) => !i.attempted).length} blank. Always mark an answer before time runs out.`);
  if (slowEasy >= 3) advice.push(`${slowEasy} easy questions took you far longer than they should. Check their shortcuts first: that time is better spent on harder ones.`);
  if (rushed >= 3) advice.push(`${rushed} answers were marked very fast and turned out wrong. Read the full question and every option before you click.`);
  if (weak.length) advice.push(`Revise first: ${weak.slice(0, 3).map((w: any) => w.chapter).join(', ')}.`);
  return { exam: ex.id, exam_name: ex.name, paper: pp.id, paper_label: pp.label, total: Math.round(total * 100) / 100, max, attempted: att, correct: cor, accuracy: att ? Math.round((cor / att) * 100) : 0,
    negative_lost: negLost, partial_marks: partialGain, subjects: Object.values(bySub), chapters, weak, strong, difficulty: byDiff, advice, items };
}

// ---- analysis: skill profile, score potential, study plan, exam strategy ----
const TYPE_NAME: any = { scq: 'Single correct', mcq: 'One or more correct', nat: 'Numerical answer', match: 'Matching', para: 'Paragraph', cat3: 'One or more correct (Category 3)' };
const clamp = (x: number) => Math.max(0, Math.min(100, Math.round(x)));
function skillsOf(R: any) {
  const it = R.items || []; const n = it.length || 1; const att = it.filter((i: any) => i.attempted);
  const cor = it.filter((i: any) => i.ok).length, part = it.filter((i: any) => i.partial).length;
  const ideal = att.reduce((s: number, i: any) => s + (Number(i.ideal) || 0), 0), used = att.reduce((s: number, i: any) => s + (Number(i.time) || 0), 0);
  const hard = it.filter((i: any) => i.difficulty === 'hard'); const negAtt = att.filter((i: any) => i.neg > 0);
  const wrongNeg = negAtt.filter((i: any) => !i.ok && !i.partial).length;
  return [
    { key: 'accuracy', label: 'Accuracy', value: att.length ? clamp(100 * (cor + 0.5 * part) / att.length) : 0, hint: 'Of the questions you answered, the share you got right.' },
    { key: 'correctness', label: 'Correctness', value: clamp(100 * cor / n), hint: 'Right answers out of every question in the paper.' },
    { key: 'speed', label: 'Speed', value: used && ideal ? clamp(100 * ideal / used) : 0, hint: 'Time a well-prepared student needs, divided by the time you took, on the questions you answered. 100 means at or faster than ideal.' },
    { key: 'coverage', label: 'Attempt rate', value: clamp(100 * att.length / n), hint: 'Share of the paper you attempted.' },
    { key: 'hard', label: 'Hard questions', value: hard.length ? clamp(100 * hard.filter((i: any) => i.ok).length / hard.length) : 0, hint: 'Share of the hard questions you solved fully.' },
    { key: 'control', label: 'Guess control', value: negAtt.length ? clamp(100 * (1 - wrongNeg / negAtt.length)) : 100, hint: 'On questions with negative marks, the share of your answers that did not cost you marks.' },
  ];
}
function analyse(ex: any, pp: any, R: any, W: any) {
  const it = R.items || [];
  const skills = skillsOf(R);
  const subj = (R.subjects || []).map((s: any) => ({ label: s.subject, value: clamp(100 * Math.max(0, s.score) / (s.max || 1)), score: Math.round(s.score * 100) / 100, max: s.max, time: s.time }));
  // score potential
  const guess = it.filter((i: any) => i.attempted && !i.ok && !i.partial && i.neg > 0).reduce((s: number, i: any) => s + i.neg, 0);
  const easyMiss = it.filter((i: any) => i.difficulty === 'easy' && !i.ok);
  const easyGain = easyMiss.reduce((s: number, i: any) => s + i.marks - Math.max(0, i.score), 0); // negatives already counted in the guess line
  const slowSec = it.filter((i: any) => i.pace === 'slow').reduce((s: number, i: any) => s + Math.max(0, i.time - i.ideal), 0);
  const blankMed = it.filter((i: any) => !i.attempted && i.difficulty !== 'hard' && i.difficulty !== 'easy');
  const avgIdeal = blankMed.length ? blankMed.reduce((s: number, i: any) => s + (i.ideal || 120), 0) / blankMed.length : 120;
  const fit = Math.min(blankMed.length, Math.floor(slowSec / avgIdeal));
  const timeGain = blankMed.slice(0, fit).reduce((s: number, i: any) => s + i.marks, 0);
  const lines: any[] = [];
  if (guess > 0) lines.push({ label: 'Leave a question blank when you cannot cut at least two options', gain: guess });
  if (easyGain > 0) lines.push({ label: `Get all ${it.filter((i: any) => i.difficulty === 'easy').length} easy questions right (you missed ${easyMiss.length})`, gain: Math.round(easyGain * 100) / 100 });
  if (timeGain > 0) lines.push({ label: `Use the ${Math.round(slowSec / 60)} minutes lost on slow questions for ${fit} medium questions you left blank`, gain: timeGain });
  const target = Math.min(R.max, Math.round((R.total + lines.reduce((s, l) => s + l.gain, 0)) * 100) / 100);
  // what to study, in order
  const fac: any = { high: 3, medium: 2, low: 1 };
  const plan = (R.chapters || []).map((c: any) => {
    const lost = Math.max(0, c.max - Math.max(0, c.score)); const w = W[c.subject + '|' + c.chapter] || 'medium';
    const mine = it.filter((i: any) => i.subject === c.subject && (i.chapter || 'General') === c.chapter && !i.ok);
    const concepts = [...new Set(mine.map((i: any) => i.concept).filter(Boolean))].slice(0, 3);
    const wrongN = mine.filter((i: any) => i.attempted).length, blankN = mine.filter((i: any) => !i.attempted).length;
    const action = wrongN >= blankN
      ? `Re-learn the idea, then redo the questions you got wrong here from the solutions below${concepts.length ? ': ' + concepts.join('; ') : ''}. Then do 15 fresh questions on it.`
      : `You knew to skip these. Learn the method from the solutions and shortcuts below${concepts.length ? ' (' + concepts.join('; ') + ')' : ''}, then do 15 timed questions.`;
    return { subject: c.subject, chapter: c.chapter, weight: w, lost: Math.round(lost * 100) / 100, wrong: wrongN, blank: blankN, priority: lost * (fac[w] || 2), action, hours: w === 'high' ? 4 : w === 'low' ? 2 : 3 };
  }).filter((p: any) => p.lost > 0).sort((a: any, b: any) => b.priority - a.priority).slice(0, 8);
  const keep = (R.chapters || []).filter((c: any) => c.n > 0 && c.correct === c.n).map((c: any) => c.chapter).slice(0, 8);
  // strategy for the next attempt
  const mins = Number(pp.minutes) || Number(ex.minutes) || 180;
  const totMax = subj.reduce((s: number, x: any) => s + x.max, 0) || 1;
  const order = subj.slice().sort((a: any, b: any) => ((b.score / Math.max(60, b.time)) - (a.score / Math.max(60, a.time))) || (b.value - a.value));
  const budget = subj.map((s: any) => ({ subject: s.label, minutes: Math.round((mins * 0.9) * s.max / totMax) }));
  const rules: string[] = []; const seen = new Set();
  for (const sec of pp.sections || []) for (const pt of sec.parts || []) {
    const k = pt.type + ':' + pt.marks + ':' + (pt.neg || 0); if (seen.has(k)) continue; seen.add(k);
    const M = Number(pt.marks), N = Number(pt.neg || 0), nm = TYPE_NAME[pt.type] || pt.type;
    if (!N) rules.push(`${nm} (+${M}): no negative marking. Never leave one blank; if time is running out, put your best estimate.`);
    else if (pt.type === 'mcq') rules.push(`${nm} (+${M}, -${N}): each correct option you mark earns partial marks, but a single wrong option costs -${N}. Mark only the options you are sure of.`);
    else if (pt.type === 'nat' || pt.type === 'para') rules.push(`${nm} (+${M}, -${N}): there are no options to guess from. Answer only when you have finished the working.`);
    else { const ev = M / 4 - N * 3 / 4; rules.push(`${nm} (+${M}, -${N}): a blind guess ${ev < 0 ? 'loses' : 'gains'} ${Math.abs(Math.round(ev * 100) / 100)} marks on average. Cut two options first; then a guess between two gains ${Math.round((M / 2 - N / 2) * 100) / 100} on average.`); }
  }
  const tips: string[] = [];
  tips.push('Two passes. First pass: answer every question you can finish within about its ideal time and move on after one and a half times that. Second pass: go back to the questions you marked for review.');
  if (order.length > 1) tips.push(`Start with ${order[0].label}: it gave you the most marks per minute. Then ${order.slice(1).map((o: any) => o.label).join(', then ')}.`);
  const slowEasy = it.filter((i: any) => i.pace === 'slow' && i.difficulty === 'easy').length; if (slowEasy) tips.push(`${slowEasy} easy questions took you too long. Read their shortcuts and other methods below; this is the cheapest time to win back.`);
  const rushed = it.filter((i: any) => i.pace === 'rushed').length; if (rushed) tips.push(`${rushed} answers were marked very fast and went wrong. Read the last line of the question and every option before you click.`);
  tips.push('Keep the last 10% of the time to recheck marked questions and the units in numerical answers.');
  return { skills, subj_radar: subj, potential: { now: R.total, target, max: R.max, lines }, plan, keep, strategy: { order: order.map((o: any) => o.label), budget, minutes: mins, rules, tips } };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: H });
  if (req.method !== 'POST') return NF();
  let b: any; try { b = await req.json(); } catch { return NF(); }
  const action = String(b.action || '');

  if (action === 'catalogue') {
    const { data: exs } = await sb.from('college_exams').select('id,name,short,category,body,mode,ui,minutes,pattern,verified,notes,priority').eq('active', true).order('priority');
    const { data: ready } = await sb.rpc('college_ready');
    return J({ exams: exs || [], ready: ready || [] });
  }
  if (action === 'chapters') {
    const { data } = await sb.from('college_chapters').select('subject,chapter_no,class_level,unit,chapter,topics,weight').eq('exam_id', String(b.exam || '')).neq('weight', 'stale').order('subject').order('chapter_no');
    return J({ exam: b.exam, chapters: data || [] });
  }

  if (action === 'mine') {
    // Involve Resume side: a signed-in Involve user sees every Involve College paper linked to their Involve ID
    const iid = await involveId(b.involve_token); if (!iid) return J({ error: 'Sign in to Involve first.' }, 401);
    const { data } = await sb.from('college_attempts').select('id,code,exam_id,mock,paper,roll,submitted_at,result->total,result->max,result->accuracy,result->exam_name,result->paper_label,result->weak').eq('involve_id', iid).not('submitted_at', 'is', null).order('submitted_at', { ascending: false }).limit(200);
    return J({ involve_id: iid, attempts: data || [] });
  }

  const acc = await access(b.code);
  if (!acc) return NF();
  if (action === 'check') return J({ ok: true, college: acc.college, city: acc.city, exams: acc.exams });

  if (action === 'admin') {
    if (!b.admin_key || b.admin_key !== acc.admin_key) return NF();
    const { data } = await sb.from('college_attempts').select('id,exam_id,mock,paper,roll,name,started_at,submitted_at,result->total,result->max,result->accuracy').eq('code', acc.code).order('started_at', { ascending: false }).limit(2000);
    return J({ college: acc.college, attempts: data || [] });
  }

  if (action === 'start') {
    const ex = await exam(String(b.exam || '')); if (!ex || !ex.active) return J({ error: 'Unknown exam.' }, 400);
    if (acc.exams && acc.exams.length && !acc.exams.includes(ex.id)) return J({ error: 'Your college plan does not include this exam.' }, 403);
    const mock = Number(b.mock); const pp = paperOf(ex, String(b.paper || 'P1')); if (!pp) return J({ error: 'Unknown paper.' }, 400);
    const roll = String(b.roll || '').trim().toUpperCase().slice(0, 40); if (!/^[A-Z0-9\-\/]{2,40}$/.test(roll)) return J({ error: 'Enter your roll number (letters and digits only).' }, 400);
    const qs = await questions(ex.id, mock, pp.id); if (qs.length < expected(pp)) return J({ error: 'This mock is still being prepared.' }, 409);
    const iid = await involveId(b.involve_token);
    const { data: prev } = await sb.from('college_attempts').select('id,submitted_at').eq('code', acc.code).eq('exam_id', ex.id).eq('mock', mock).eq('paper', pp.id).eq('roll', roll).maybeSingle();
    if (prev) { if (prev.submitted_at) return J({ error: 'You have already taken this paper. Open your report instead.', attempt: prev.id, done: true }, 409); return J({ attempt: prev.id, resumed: true }); }
    const { count } = await sb.from('college_attempts').select('roll', { count: 'exact', head: true }).eq('code', acc.code);
    if ((count || 0) >= acc.seats * 40) return J({ error: 'Your college has used all its test seats. Ask your coordinator.' }, 403);
    const { data, error } = await sb.from('college_attempts').insert({ code: acc.code, exam_id: ex.id, mock, paper: pp.id, roll, name: String(b.name || '').slice(0, 80) || null, involve_id: iid }).select('id').single();
    if (error) return J({ error: 'Could not start the paper. Try again.' }, 409);
    return J({ attempt: data.id });
  }

  const { data: at } = await sb.from('college_attempts').select('*').eq('id', String(b.attempt || '')).eq('code', acc.code).maybeSingle();
  if (!at) return NF();
  const ex = await exam(at.exam_id); const pp = paperOf(ex, at.paper);
  const now = Date.now();
  const ss: any = at.section_started || {};
  const sectional = pp.timing === 'section';
  const secMin = (id: string) => Number((pp.sections.find((s: any) => s.id === id) || {}).minutes || 0);
  const clockStart = (k: string) => (ss[k] ? Date.parse(ss[k]) : null);
  const leftFor = (k: string, minutes: number) => { const st = clockStart(k); return st ? Math.round(minutes * 60 - (now - st) / 1000) : minutes * 60; };
  const paperLeft = () => leftFor('_paper', Number(pp.minutes));
  const bonusSec = (pp.sections || []).find((s: any) => s.bonus);
  const bonusOn = !!(bonusSec && ss._bonus);
  const mainIds = (qs: any[]) => layout(pp, qs).map((x: any) => String(x.q.id));
  const currentSec = () => { if (!sectional) return null; for (const s of pp.sections) { if (!ss[s.id] || leftFor(s.id, s.minutes) > -GRACE) return s.id; } return null; };

  if (action === 'link') { const iid = await involveId(b.involve_token); if (!iid) return J({ error: 'Sign in to Involve first.' }, 401); await sb.from('college_attempts').update({ involve_id: iid }).eq('id', at.id); return J({ ok: true }); }

  if (action === 'paper') {
    if (at.submitted_at) return J({ done: true });
    if (!ss._paper) { ss._paper = new Date().toISOString(); }
    let cur = null as any;
    if (sectional) { cur = currentSec(); if (cur && !ss[cur]) ss[cur] = new Date().toISOString(); }
    await sb.from('college_attempts').update({ section_started: ss }).eq('id', at.id);
    const qs = await questions(ex.id, at.mock, pp.id);
    let L = (bonusOn ? layout(pp, qs, true).filter((x: any) => x.sec.bonus) : layout(pp, qs)).map(pub);
    const secs = pp.sections.filter((s: any) => !s.bonus || bonusOn).map((s: any) => ({ id: s.id, subject: s.subject, minutes: s.minutes || null, parts: s.parts, bonus: !!s.bonus }));
    let locked = sectional ? pp.sections.filter((s: any) => s.id !== cur).map((s: any) => s.id) : [];
    if (bonusOn) locked = pp.sections.filter((s: any) => !s.bonus).map((s: any) => s.id);
    const bonus = bonusSec ? { offered: true, unlocked: bonusOn, count: bonusSec.parts.reduce((a: number, p: any) => a + p.count, 0), rule: ex.pattern?.bonus?.rule || null } : null;
    if (sectional) L = L.filter((x: any) => x.section === cur);
    return J({ exam: { id: ex.id, name: ex.name, ui: ex.ui, mode: ex.mode, short: ex.short }, paper: { id: pp.id, label: pp.label, minutes: pp.minutes, timing: pp.timing }, sections: secs, current: cur, locked,
      seconds_left: sectional ? Math.max(0, leftFor(cur, secMin(cur))) : Math.max(0, paperLeft()), items: L, answers: at.answers || {}, status: at.status || {}, times: (at.timeline && at.timeline[0]) || {}, roll: at.roll, name: at.name, bonus, no_early_switch: sectional });
  }

  if (action === 'bonus') {
    if (!bonusSec || at.submitted_at) return J({ error: 'No bonus questions for this paper.' }, 400);
    if (paperLeft() < -GRACE) return J({ error: 'Time is over.' }, 409);
    if (!ss._bonus) {
      const ids = mainIds(await questions(ex.id, at.mock, pp.id)); const a = at.answers || {};
      const missing = ids.filter((k: string) => { const v = a[k]; return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length); }).length;
      if (missing) return J({ error: `Answer all questions first. ${missing} still unanswered.`, missing }, 409);
      ss._bonus = new Date().toISOString();
      await sb.from('college_attempts').update({ section_started: ss }).eq('id', at.id);
    }
    return J({ ok: true });
  }

  if (action === 'save') {
    if (at.submitted_at) return J({ done: true });
    const over = sectional ? (currentSec() === null) : paperLeft() < -GRACE;
    const ans: any = { ...(at.answers || {}) }; const st: any = { ...(at.status || {}) };
    const times: any = { ...((at.timeline && at.timeline[0]) || {}) };
    if (!over) {
      const cur = sectional ? currentSec() : null;
      const allQ = await questions(ex.id, at.mock, pp.id);
      const bonusIds = new Set(bonusSec ? allQ.filter((q: any) => q.section === bonusSec.id).map((q: any) => String(q.id)) : []);
      const allowed = new Set(allQ.filter((q: any) => (!sectional || q.section === cur) && (bonusOn ? bonusIds.has(String(q.id)) : !bonusIds.has(String(q.id)))).map((q: any) => String(q.id)));
      const A = b.answers && typeof b.answers === 'object' ? b.answers : {};
      for (const k of Object.keys(A).slice(0, 400)) if (allowed.has(k)) { const v = A[k]; ans[k] = Array.isArray(v) ? v.slice(0, 4).map((x: any) => Number(x)) : v === null ? null : String(v).slice(0, 16); }
      const S = b.status && typeof b.status === 'object' ? b.status : {};
      for (const k of Object.keys(S).slice(0, 400)) if (allowed.has(k) && ['not_visited', 'not_answered', 'answered', 'marked', 'answered_marked'].includes(S[k])) st[k] = S[k];
      const T = b.times && typeof b.times === 'object' ? b.times : {};
      for (const k of Object.keys(T).slice(0, 400)) if (allowed.has(k)) times[k] = Math.min(36000, Math.max(0, Number(T[k]) || 0));
    }
    // sectional exams (MHT CET): moving on closes the current section
    if (sectional && b.next_section && !over) { const cur0 = currentSec(); if (cur0 && leftFor(cur0, secMin(cur0)) > 0) return J({ error: 'The next section opens only when this section\'s time is over.', seconds_left: leftFor(cur0, secMin(cur0)) }, 409); }
    if (sectional && b.next_section && !over) { const cur = currentSec(); if (cur) { const i = pp.sections.findIndex((s: any) => s.id === cur); ss[cur] = new Date(now - (secMin(cur) * 60 + GRACE + 1) * 1000).toISOString(); const nx = pp.sections[i + 1]; if (nx && !ss[nx.id]) ss[nx.id] = new Date().toISOString(); } }
    await sb.from('college_attempts').update({ answers: ans, status: st, timeline: [times], section_started: ss }).eq('id', at.id);
    return J({ ok: true, over, seconds_left: sectional ? (currentSec() ? Math.max(0, leftFor(currentSec(), secMin(currentSec()))) : 0) : Math.max(0, paperLeft()), current: currentSec() });
  }

  if (action === 'submit' || action === 'report') {
    let result = at.result;
    if (!(at.submitted_at && result)) {
      if (action === 'report') return J({ error: 'Submit the paper first.' }, 409);
      const qs = await questions(ex.id, at.mock, pp.id);
      result = grade(ex, pp, qs, at.answers || {}, (at.timeline && at.timeline[0]) || {}, at.status || {}, bonusOn);
      if (bonusSec) result.bonus = { unlocked: bonusOn };
      result.skills = skillsOf(result);
      await sb.from('college_attempts').update({ result, submitted_at: new Date().toISOString() }).eq('id', at.id);
    } else if (!result.skills) {
      result.skills = skillsOf(result);
      await sb.from('college_attempts').update({ result }).eq('id', at.id);
    }
    // fresh explanations (methods may have been added after the attempt)
    const ids = (result.items || []).map((i: any) => i.id);
    if (ids.length) {
      const { data: qm } = await sb.from('college_questions').select('id,methods,solution,shortcut,mistake').in('id', ids);
      const byId: any = {}; for (const q of qm || []) byId[q.id] = q;
      result.items = result.items.map((i: any) => byId[i.id] ? { ...i, methods: byId[i.id].methods || i.methods || null, solution: byId[i.id].solution || i.solution, shortcut: byId[i.id].shortcut || i.shortcut, mistake: byId[i.id].mistake || i.mistake } : i);
    }
    const { data: chs } = await sb.from('college_chapters').select('subject,chapter,weight').eq('exam_id', ex.id);
    const W: any = {}; for (const c of chs || []) W[c.subject + '|' + c.chapter] = c.weight;
    const extra = analyse(ex, pp, result, W);
    const { data: peers } = await sb.from('college_attempts').select('total:result->total,skills:result->skills').eq('exam_id', at.exam_id).eq('mock', at.mock).eq('paper', at.paper).not('submitted_at', 'is', null).not('code', 'like', 'IC-QA%').limit(5000);
    const sc = (peers || []).map((p: any) => Number(p.total)).filter((x: number) => isFinite(x));
    const below = sc.filter((x: number) => x < result.total).length;
    const avg: any = {}; let np = 0;
    for (const p of peers || []) if (Array.isArray(p.skills)) { np++; for (const s of p.skills) avg[s.key] = (avg[s.key] || 0) + Number(s.value || 0); }
    const cohort_skills = np > 1 ? extra.skills.map((s: any) => ({ key: s.key, label: s.label, value: Math.round((avg[s.key] || 0) / np) })) : null;
    return J({ ...result, ...extra, cohort_skills, cohort: { takers: Math.max(1, sc.length), rank: sc.filter((x: number) => x > result.total).length + 1, percentile: sc.length > 1 ? Math.round((below / (sc.length - 1)) * 1000) / 10 : null }, roll: at.roll, name: at.name, involve_linked: !!at.involve_id });
  }
  return NF();
});
