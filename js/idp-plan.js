// Printed IDP: one A4 sheet per player, two sides. Pure rendering, no database access.
// Leaves out attendance, fitness, date of birth and coach names on purpose.

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// One entry per score coaches already record.
export const FOCUS_TEXT = {
  attitude: {
    title: 'Set the standard in training',
    strong: 'You bring effort and intensity through the week.',
    good: 'You work at match speed from the first practice. You react first when the ball changes hands.',
    action: 'Win the first five minutes of every practice.',
    ask: 'When did you set the tempo tonight?'
  },
  communication: {
    title: 'Talk earlier',
    strong: 'You help teammates with early, clear information.',
    good: 'You call before the pass arrives. Teammates can act on what you say.',
    action: 'Give one early call each time the ball moves: "press", "hold" or "turn".',
    ask: 'When did you call early tonight?'
  },
  performance: {
    title: 'Take the session into the game',
    strong: 'You take on the session theme and use it.',
    good: 'You use the session theme in the game at the end, with no reminder from your coach.',
    action: 'Know the theme before you start. Show it three times in the final game.',
    ask: 'What was the theme tonight, and when did you use it?'
  },
  mindset: {
    title: 'Aggressive without the ball, calm on it',
    strong: 'You compete without the ball and stay calm on it.',
    good: 'You press to win it back. When you have the ball, you take a look and pick the right pass.',
    action: 'After every mistake, react within three seconds.',
    ask: 'What did you do straight after a mistake?'
  },
  physical: {
    title: 'Sprint, recover, go again',
    strong: 'You sprint, recover and win first contacts.',
    good: 'You sprint to recover the ball. You win first contact late in the game as well as early.',
    action: 'Sprint on every recovery run, including the last one.',
    ask: 'Which recovery run are you proud of?'
  },
  impact: {
    title: 'Affect the game from your position',
    strong: 'You affect matches from your position.',
    good: 'You do the main jobs of your role often enough to help the team.',
    action: 'Pick one job from your role page. Do it five times in each half.',
    ask: 'Which job did you pick, and how often did you do it?'
  }
};

const KEEPER_AREAS = [
  ['Dealing with shots', 'You are set before the shot. You save it or parry it to safety.'],
  ['Balls in behind', 'You decide to come or hold, and you commit. You talk to your defenders.'],
  ['Crosses and high balls', 'You command the box with your voice. You catch or punch with two hands.'],
  ['Distribution', 'You find a teammate\'s feet or the space in front of them. You know your options before the ball arrives.']
];

// Player wording of the position profiles in the coaching curriculum.
const ROLES = {
  GK: ['goalkeeper',
    ['Always give the defence a way out', 'Look forward first, then to the centre backs', 'Play short to feet or long to a target'],
    ['Organise the back line with your voice', 'Come for crosses with no hesitation', 'Read through balls early'],
    ['Won it: start the attack fast', 'Choose: go long to beat the press, or keep it short', 'After a save, look up and go']],
  CB: ['centre back',
    ['Play forward when the option is on', 'Drive into midfield when you have space', 'Play through the press and stay calm'],
    ['Win the first contact and the second ball', 'Stay goal side', 'Keep the line compact and keep talking'],
    ['Won it: look to play forward', 'Lost it: sprint back towards your goal', 'Read when to step up and intercept']],
  FB: ['full back',
    ['Overlap and underlap to create width', 'Combine with your winger to make a 2v1', 'Deliver crosses and cutbacks'],
    ['Track the winger', 'Get goal side as soon as we lose it', 'Talk to your centre back and hold the line'],
    ['Won it: drive forward', 'Lost it: sprint back', 'Read when to stay and when to join in']],
  W: ['winger',
    ['Stay wide to stretch the pitch', 'Drive at defenders 1v1', 'Come inside to shoot or combine'],
    ['Press their full back. You set the tempo', 'Track back to help your full back', 'Cut out passes through the middle'],
    ['Won it: run in behind', 'Lost it: get back and goal side', 'Ball won wide: deliver or attack']],
  CM: ['centre midfielder',
    ['Receive on the half turn and play forward', 'Speed the game up when we have the advantage. Slow it when we need control', 'Arrive late in the box'],
    ['Block the passing lane, then press the ball', 'Cover the centre back when they step out', 'Tell the team the defensive shape'],
    ['Won it: look forward first', 'Lost it: get goal side and compact', 'Read the second ball and get there first']],
  CF: ['centre forward',
    ['Hold the ball up and link play', 'Run in behind to stretch the defence', 'Finish with quality under pressure'],
    ['Set the press. The team follows you', 'Wait for the trigger, then go', 'Cut off the pass to their keeper'],
    ['Won it: run in behind', 'Lost it: press the ball or block the pass', 'Read when to drop and when to stay high']]
};
const ROLE_OF = { GK: 'GK', CB: 'CB', RB: 'FB', LB: 'FB', RW: 'W', LW: 'W', CDM: 'CM', CM: 'CM', CAM: 'CM', CF: 'CF', ST: 'CF' };

const lines = n => '<u></u>'.repeat(n);
const colour = v => v < 2.5 ? '#C45A00' : v <= 3.5 ? '#2A8C3F' : '#A57F12';

function scoreTable(rows) {
  return `<h2>My scores so far</h2><table><tr><th></th><th>Aug to Oct</th><th>Since Nov</th><th>Season</th><th></th><th>Group average</th></tr>
    ${rows.map(r => `<tr><td>${esc(r.label)}</td><td>${r.first === null ? '' : r.first.toFixed(1)}</td><td>${r.second === null ? '' : r.second.toFixed(1)}</td>
      <td><b style="color:${colour(r.avg)}">${r.avg.toFixed(1)}</b></td>
      <td class="bar"><div><s style="width:${r.avg * 20}%;background:${colour(r.avg)}"></s>${r.grp === null ? '' : `<em style="left:${r.grp * 20}%"></em>`}</div></td>
      <td>${r.grp === null ? '' : r.grp - r.avg >= 0.05 ? (r.grp - r.avg).toFixed(1) + ' to close' : 'At or above'}</td></tr>`).join('')}
    </table><p class="key">Scores are out of 5. Orange is below 2.5, green is 2.5 to 3.5, gold is above 3.5. The dark line shows the group average.</p>`;
}

// d: { name, group, pos, strengths[], focus[], rows[], comments[{label,text}], note, when, next, showScores }
export function planHTML(d) {
  const role = ROLES[ROLE_OF[d.pos]] || null;
  const keeper = d.pos === 'GK';
  const until = d.next ? ` until ${esc(d.next)}` : '';
  const head = title => `<header><img src="images/crest.png" alt=""><div><b>${esc(d.name)}</b><span>${esc(d.group)}${role ? ', ' + role[0] : ''}</span></div>
    <div class="r">${title}<span>${esc(d.when)}<br>Next review: ${d.next ? esc(d.next) : '______________'}</span></div></header>`;
  const foot = '<footer><span>Bognor Regis Town FC Academy</span><span>For the player and their parent or carer</span></footer>';
  const goal = n => `<div class="goal"><b>My goal</b>${lines(n)}</div>`;

  const strengths = d.strengths.length
    ? d.strengths.map(k => `<div class="tint"><b>${esc(d.labels[k])}</b>${FOCUS_TEXT[k].strong}</div>`).join('')
    : `<div class="write wide">${lines(2)}</div>`;

  const focus = keeper
    ? KEEPER_AREAS.map((a, i) => `<div class="focus"><h3><i>${i + 1}</i>${a[0]}</h3><p><b>What good looks like</b>${a[1]}</p>${goal(2)}</div>`).join('')
    : [0, 1].map(i => {
        const t = FOCUS_TEXT[d.focus[i]];
        return t
          ? `<div class="focus"><h3><i>${i + 1}</i>${t.title}</h3><p><b>What good looks like</b>${t.good}</p><p><b>Do this every session</b>${t.action}</p>${goal(3)}</div>`
          : `<div class="focus"><h3><i>${i + 1}</i><u class="t"></u></h3><p><b>What good looks like</b>${lines(2)}</p><p><b>Do this every session</b>${lines(1)}</p>${goal(3)}</div>`;
      }).join('');

  const asks = keeper ? ['Which of your four goals did you work on tonight?'] : d.focus.map(k => FOCUS_TEXT[k]?.ask).filter(Boolean);
  const comments = d.comments.length || d.note
    ? `<h2>What my coaches have seen</h2>${d.note ? `<div class="tint note">${esc(d.note)}</div>` : ''}
       ${d.comments.length ? `<div class="two">${d.comments.map(c => `<div class="tint"><b>${esc(c.label)}</b>${esc(c.text)}</div>`).join('')}</div>` : ''}`
    : '';

  return `<section class="plan-sheet"><div class="plan-in">${head('My development plan')}
      <h2>My strongest areas</h2><div class="two">${strengths}</div>
      <h2>${keeper ? 'My four goalkeeper goals' : 'My focus'}${until}</h2><div class="two${keeper ? ' gk' : ''}">${focus}</div>
      <h2>In my words</h2><div class="write"><div>What have I done well this season?${lines(2)}</div><div>What will I do differently?${lines(2)}</div><div>How can my coaches help me?${lines(1)}</div></div>
      <div class="sign"><div>Player</div><div>Parent or carer</div><div>Your coaching team</div><div>Date</div></div></div>${foot}</section>
    <section class="plan-sheet"><div class="plan-in">${head('My role')}
      ${role ? `<h2>What we expect from a ${role[0]}</h2><div class="three">${['With the ball', 'Without the ball', 'When the ball changes hands'].map((t, i) =>
        `<div class="role"><b>${t}</b><ul>${role[i + 1].map(x => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>` : ''}
      ${d.showScores && d.rows.length ? scoreTable(d.rows) : ''}
      ${comments}
      ${asks.length ? `<h2>For parents and carers</h2><div class="tint">On the way home, try asking: ${asks.map(a => `<b>${a}</b>`).join('')}</div>` : ''}
      <h2>Halfway check with my coach</h2><div class="check"><span>Date: ______________</span><span>&#9633; On track</span><span>&#9633; Nearly</span><span>&#9633; Needs a new plan</span></div>
      <h2>Notes from the meeting</h2><div class="write">${lines(d.showScores || comments ? 4 : 9)}</div></div>${foot}</section>`;
}

// Shrinks a side a little if a long comment pushes it past one page. Returns false if it still will not fit.
export function fitSheets(root) {
  let ok = true;
  root.querySelectorAll('.plan-sheet').forEach(sheet => {
    const inner = sheet.querySelector('.plan-in');
    const foot = sheet.querySelector('footer');
    let size = 100;
    const over = () => inner.offsetTop + inner.scrollHeight > foot.offsetTop - 4;
    inner.style.fontSize = '';
    while (over() && size > 80) { size -= 4; inner.style.fontSize = size + '%'; }
    const bad = over();
    sheet.classList.toggle('plan-over', bad);
    if (bad) ok = false;
  });
  return ok;
}
