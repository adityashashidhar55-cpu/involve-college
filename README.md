# Involve College

Real-pattern mock tests for PU colleges: JEE Main, JEE Advanced, KCET, COMEDK, NEET, BITSAT, VITEEE, MHT CET, WBJEE, AP/TG EAPCET, IISER IAT, CUET UG, with more exams (boards, olympiads, NDA, CLAT, IPMAT and others) in the catalogue.

Part of Involve Resume. Linked to it by the **Involve ID** (the Involve Resume account id): a student can save any report to their Involve Resume profile (`involveresume.com/app/college-link.html`).

## Pages
- `index.html`: landing page for colleges
- `exams.html`: every exam with its pattern and full chapter list
- `start.html`: student login (college code + roll number), choose exam, mock and paper
- `exam.html`: the exam console. CBT exams use the NTA / TCS iON candidate layout; OMR exams (KCET, NEET, WBJEE) use a booklet plus an OMR sheet where a darkened bubble cannot be changed
- `report.html`: score, rank, subject and chapter analysis, time per question, and every question with solution, shortcut and common trap
- `admin.html`: college coordinator dashboard and CSV export

## Backend (Supabase project exotwhyhdagdfrptxtzg)
- Edge function `college-exam` (source in `supabase/functions/college-exam`). Answer keys stay on the server until a paper is submitted; the clock runs on the server.
- Tables: `college_exams`, `college_chapters`, `college_questions`, `college_access`, `college_attempts`, `college_jobs`.
- Question pipeline: Nemotron (OpenRouter) writes original questions, an independent free model solves them blind, Claude Opus 5.5 reviews every batch (key, solution, shortcut, trap, level) and fixes or rejects. Rejected items are rewritten (`college_refill()`).
- Run the queue: `select public.college_run(5,22,12);`
- Add a college: `insert into college_access(code, college, city, seats, expires_at) values ('CODE', 'College name', 'City', 300, '2027-06-30');` then read `admin_key` for the coordinator.
- Build a new full mock: `select public.college_build_mock('kcet', 3);`
