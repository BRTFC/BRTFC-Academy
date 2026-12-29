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
    action: 'Win the first five minutes of every practice.'
  },
  communication: {
    title: 'Talk earlier',
    strong: 'You help teammates with early, clear information.',
    good: 'You call before the pass arrives. Teammates can act on what you say.',
    action: 'Give one early call each time the ball moves: "press", "hold" or "turn".'
  },
  performance: {
    title: 'Take the session into the game',
    strong: 'You take on the session theme and use it.',
    good: 'You use the session theme in the game at the end, with no reminder from your coach.',
    action: 'Know the theme before you start. Show it three times in the final game.'
  },
  mindset: {
    title: 'Aggressive without the ball, calm on it',
    strong: 'You compete without the ball and stay calm on it.',
    good: 'You press to win it back. When you have the ball, you take a look and pick the right pass.',
    action: 'After every mistake, react within three seconds.'
  },
  physical: {
    title: 'Sprint, recover, go again',
    strong: 'You sprint, recover and win first contacts.',
    good: 'You sprint to recover the ball. You win first contact late in the game as well as early.',
    action: 'Sprint on every recovery run, including the last one.'
  },
  impact: {
    title: 'Affect the game from your position',
    strong: 'You affect matches from your position.',
    good: 'You do the main jobs of your role often enough to help the team.',
    action: 'Pick one job from your role page. Do it five times in each half.'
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

// Specific strengths a coach can pick, by role. Taken from the curriculum position profiles.
const STRENGTHS = {
  GK: [
    ['Set before the shot', 'Your feet are still and your hands are ready when the shot comes.'],
    ['Safe parries', 'You push shots wide, away from the danger area.'],
    ['Brave in 1v1s', 'You hold your shape until the attacker commits.'],
    ['Commands the box', 'You call early and come for crosses.'],
    ['Reads balls in behind', 'You decide early to come or hold, and you commit.'],
    ['Organises the back line', 'Your voice keeps the defence in the right place.'],
    ['Plays out with purpose', 'You find a teammate, short or long.'],
    ['Starts attacks fast', 'You look up and release the ball early after a save.']],
  CB: [
    ['Wins first contact', 'You attack the ball in the air and on the ground.'],
    ['Reacts to second balls', 'You are first to the loose ball.'],
    ['Plays forward', 'You find a forward pass when it is on.'],
    ['Calm under the press', 'You keep the ball when a player closes you down.'],
    ['Steps into midfield', 'You drive forward with the ball when you have space.'],
    ['Reads danger', 'You step up and intercept before the pass arrives.'],
    ['Organises the line', 'You keep the defence compact with your voice.'],
    ['Recovers fast', 'You sprint back and get goal side.']],
  FB: [
    ['Strong in 1v1 defending', 'You stay on your feet and win your duels.'],
    ['Tracks runners', 'You stay with the winger and block the easy ball.'],
    ['Overlaps and underlaps', 'You time your run to create a 2v1.'],
    ['Quality of delivery', 'Your crosses and cutbacks find teammates.'],
    ['Recovers fast', 'You sprint back and get goal side when we lose it.'],
    ['Good support angles', 'You give the ball carrier a safe pass.'],
    ['Picks when to join in', 'You know when to stay and when to attack.'],
    ['Drives forward', 'You carry the ball into space when we win it.']],
  W: [
    ['Attacks defenders 1v1', 'You drive at your full back and get past them.'],
    ['Close control', 'You keep the ball in tight areas.'],
    ['Final ball', 'Your crosses and passes create chances.'],
    ['Comes inside to hurt teams', 'You move onto your strong foot to shoot or combine.'],
    ['Runs in behind', 'You sprint into space as soon as we win the ball.'],
    ['Starts the press', 'You press their full back and the team follows.'],
    ['Tracks back', 'You get goal side and help your full back.'],
    ['Holds the width', 'You stretch the pitch and make space for others.']],
  CM: [
    ['Receives on the half turn', 'You open your body and see forward before the ball comes.'],
    ['Plays through the lines', 'You find passes that take opponents out of the game.'],
    ['Controls the tempo', 'You know when to speed the game up and when to slow it.'],
    ['Calm in tight areas', 'You keep the ball when two players press you.'],
    ['Wins the ball back', 'You press at the right time and win your duels.'],
    ['Blocks passing lanes', 'You protect the back four with your position.'],
    ['Arrives late in the box', 'You time your run and become a goal threat.'],
    ['Reads second balls', 'You get to the loose ball first.']],
  CF: [
    ['Holds the ball up', 'You keep the ball with a defender on your back.'],
    ['Links the play', 'You bring midfielders and wingers into the attack.'],
    ['Runs in behind', 'You time your run and stretch the defence.'],
    ['Finishes under pressure', 'You stay calm and hit the target.'],
    ['Leads the press', 'You wait for the trigger, then go. The team follows.'],
    ['Makes space for others', 'You move defenders so a teammate can receive.'],
    ['Strong in the air', 'You compete for high balls and set pieces.'],
    ['Combines in tight areas', 'You play quick passes near the box.']]
};
const STRENGTHS_ALL = [
  ['Talks early', 'You give teammates clear information before the ball arrives.'],
  ['Reacts to mistakes', 'You move on and win your next action.'],
  ['Sets the training standard', 'You work at match speed from the first practice.'],
  ['Helps teammates', 'You support others with your words and your work.']
];
export const strengthOptions = pos => [...(STRENGTHS[ROLE_OF[pos]] || []), ...STRENGTHS_ALL];

// Specific focus areas a coach can pick, by role: title, what good looks like, what to do every session.
// Keepers are not listed because they always get the four goalkeeper areas.
const FOCUS = {
  CB: [
    ['Win the first contact', 'You move early and attack the ball at its highest point.', 'Take one step towards every ball in the air before it drops.'],
    ['React to second balls', 'You move as the first header is won. You get to the loose ball first.', 'After every duel near you, take three fast steps to the next ball.'],
    ['Play forward first', 'You look forward before you look sideways. You pass into midfield when it is on.', 'Take one look forward before every pass to you.'],
    ['Stay calm when pressed', 'You take a good first touch away from the presser and find a teammate.', 'Know your next pass before the ball comes.'],
    ['Step up and intercept', 'You read the pass and get there before the striker.', 'Try to win one ball in front of your striker in every game practice.'],
    ['Organise the line', 'The back line moves together because you tell it when.', 'Call "up", "hold" or "drop" each time the ball moves.'],
    ['Defend the space behind', 'You turn early and get goal side before the ball is played over you.', 'Stand side on whenever their passer has time on the ball.'],
    ['Drive into midfield', 'You carry the ball forward until an opponent has to come to you.', 'When you have space in front, take three touches forward before you pass.']],
  FB: [
    ['Win your 1v1 duels', 'You slow the winger down, stay on your feet and pick your moment.', 'Get within arm\'s length, stand side on, and wait for the bad touch.'],
    ['Track the runner', 'You see the ball and your winger. You do not lose the run behind you.', 'Look over your shoulder every few seconds when the ball is on the far side.'],
    ['Time your overlap', 'You run when your winger is ready to pass, at full speed.', 'Make one overlap or underlap each time your winger faces their full back.'],
    ['Better crosses and cutbacks', 'You look up before you cross and pick out a teammate.', 'Look up once before every delivery.'],
    ['Recover goal side', 'You sprint the moment we lose the ball and get between it and our goal.', 'Win the first three steps every time we lose it.'],
    ['Know when to stay', 'You check who is covering before you go forward.', 'Check your centre back before every forward run.'],
    ['Give a safe pass', 'You are open for the ball carrier before they need you.', 'Move into a new position after every pass you make.'],
    ['Defend the back post', 'You tuck in when the cross comes from the far side, and you win the header.', 'Touch your player, then find the ball, on every far side cross.']],
  W: [
    ['Attack your full back 1v1', 'You run at them with speed and change direction close to them.', 'Take on your defender each time you are 1v1 in the final third.'],
    ['Keep the ball close', 'You use small touches so the ball stays within one step.', 'Use both feet in every dribbling practice.'],
    ['Improve your final ball', 'You look up and pick the pass, cross or shot that suits the picture.', 'Look up once before you enter the box.'],
    ['Come inside or go wide', 'You read your defender\'s feet and attack the side they leave open.', 'Try one of each in every game practice.'],
    ['Run in behind', 'You start your run as we win the ball, before the pass is ready.', 'Make a run behind each time a midfielder looks up.'],
    ['Lead the press', 'You close their full back at speed and block the pass inside.', 'Sprint the first five steps each time their full back receives.'],
    ['Track back', 'You get goal side of their full back and help yours.', 'Get back past the halfway line before their next pass.'],
    ['Hold the width', 'You stay near the touchline until the ball is ready to come to you.', 'Start each attack with your heels near the line.']],
  CM: [
    ['Scan before you receive', 'You know what is behind you before the ball arrives.', 'Take two looks over your shoulder before every pass to you.'],
    ['Receive on the half turn', 'You open your body and play forward on your second touch.', 'Set your body side on before the ball leaves your teammate.'],
    ['Play through the lines', 'You pass past opponents to a teammate who can attack.', 'Look for the furthest safe pass first.'],
    ['Control the tempo', 'You know when to speed up and when to keep the ball.', 'Tell yourself "go" or "keep" before each touch.'],
    ['Keep the ball in tight areas', 'You protect it with your body and find a way out.', 'Take your first touch away from the nearest opponent.'],
    ['Press to a plan', 'You block the pass behind you, then press the ball.', 'Look behind you once before you press.'],
    ['Win second balls', 'You read where the ball will drop and get there first.', 'Move towards the drop as soon as two players jump.'],
    ['Arrive late in the box', 'You time your run to meet the cutback.', 'Join one attack in the box in every game practice.']],
  CF: [
    ['Hold the ball up', 'You feel the defender, protect the ball and bring others in.', 'Get your body between ball and defender before your first touch.'],
    ['Link the play', 'You set the ball to a teammate who faces forward, then move.', 'Pass and spin after every ball into your feet.'],
    ['Time your run in behind', 'You stay onside and go as the passer looks up.', 'Go away from the ball first, then sprint behind.'],
    ['Finish under pressure', 'You pick your spot early and hit the target.', 'Look at the keeper once before every shot.'],
    ['Lead the press', 'You wait for the trigger, then go at full speed. The team follows.', 'Call "press" each time you go.'],
    ['Block the pass to their keeper', 'You curve your run so they can only play one way.', 'Run on a curve every time you close a centre back.'],
    ['Attack the box', 'You get across your defender to meet the cross.', 'Make a near post or far post run on every cross.'],
    ['Drop or stay high', 'You read the space and choose. You do not stand in between.', 'Look for the space before each of our attacks.']]
};
const FOCUS_ALL = [
  ['Talk earlier', FOCUS_TEXT.communication.good, FOCUS_TEXT.communication.action],
  ['React to mistakes', 'You recover and win your next action. Your head stays up.', 'After every mistake, react within three seconds.'],
  ['Train at match speed', FOCUS_TEXT.attitude.good, FOCUS_TEXT.attitude.action],
  ['Sprint, recover, go again', FOCUS_TEXT.physical.good, FOCUS_TEXT.physical.action]
];
export const focusOptions = pos => [...(FOCUS[ROLE_OF[pos]] || []), ...FOCUS_ALL];

const lines = n => '<u></u>'.repeat(n);
// Colour follows the printed figure, so two scores of 3.5 always match.
const colour = v => +v.toFixed(1) < 2.5 ? '#C45A00' : +v.toFixed(1) <= 3.5 ? '#2A8C3F' : '#A57F12';

// Within 0.15 counts as in line, the same cut off the coach screen uses
function againstGroup(r) {
  if (r.grp === null) return '';
  const gap = r.avg - r.grp;
  return Math.abs(gap) < 0.15 ? 'In line with group average' : gap > 0 ? 'Above group average' : 'Below group average';
}

function scoreTable(rows) {
  return `<h2>My scores so far</h2><table><tr><th></th><th>Aug to Oct</th><th>Since Nov</th><th>Season</th><th></th><th>Compared with my group</th></tr>
    ${rows.map(r => `<tr><td>${esc(r.label)}</td><td>${r.first === null ? '' : r.first.toFixed(1)}</td><td>${r.second === null ? '' : r.second.toFixed(1)}</td>
      <td><b style="color:${colour(r.avg)}">${r.avg.toFixed(1)}</b></td>
      <td class="bar"><div><s style="width:${r.avg * 20}%;background:${colour(r.avg)}"></s>${r.grp === null ? '' : `<em style="left:${r.grp * 20}%"></em>`}</div></td>
      <td>${againstGroup(r)}</td></tr>`).join('')}
    </table><p class="key">Scores are out of 5. Orange is below 2.5, green is 2.5 to 3.5, gold is above 3.5. The dark line shows the group average.</p>`;
}

// d: { name, group, pos, strengths[], picked[], focus[], autoFocus[], rows[], comments[{label,text}], note, when, next, showScores }
export function planHTML(d) {
  const role = ROLES[ROLE_OF[d.pos]] || null;
  const keeper = d.pos === 'GK';
  const head = title => `<header><img src="images/crest.png" alt=""><div><b>${esc(d.name)}</b><span>${esc(d.group)}${role ? ', ' + role[0] : ''}</span></div>
    <div class="r">${title}<span>${esc(d.when)}<br>Next review: ${d.next ? esc(d.next) : '______________'}</span></div></header>`;
  const foot = '<footer><span>Bognor Regis Town FC Academy</span><span>For the player and their parent or carer</span></footer>';
  const goal = n => `<div class="goal"><b>My goal</b>${lines(n)}</div>`;

  // A coach's pick comes first. Without one, fall back to the best scores and say what the numbers show.
  const options = strengthOptions(d.pos);
  const facts = r => [
    r.first !== null && r.second !== null && r.second - r.first >= 0.25 ? `Up ${(r.second - r.first).toFixed(1)} since October.` : '',
    againstGroup(r) === 'Above group average' ? 'Above group average.' : ''
  ].filter(Boolean).join(' ');
  const strengthBoxes = [0, 1].map(i => {
    const pick = options.find(o => o[0] === d.picked[i]);
    if (pick) return `<div class="tint"><b>${pick[0]}</b>${pick[1]}</div>`;
    const r = d.rows.find(x => x.key === d.strengths[i]);
    return r ? `<div class="tint"><b>${esc(r.label)}</b>${FOCUS_TEXT[r.key].strong} ${d.showScores ? facts(r) : ''}</div>` : '';
  }).filter(Boolean);
  const strengths = strengthBoxes.length ? strengthBoxes.join('') : `<div class="write wide">${lines(2)}</div>`;

  const focus = keeper
    ? KEEPER_AREAS.map((a, i) => `<div class="focus"><h3><i>${i + 1}</i>${a[0]}</h3><p><b>What good looks like</b>${a[1]}</p>${goal(2)}</div>`).join('')
    : [0, 1].map(i => {
        const pick = focusOptions(d.pos).find(o => o[0] === d.focus[i]);
        const t = pick ? { title: pick[0], good: pick[1], action: pick[2] }
          : d.focus[i] === 'blank' ? null : FOCUS_TEXT[d.autoFocus[i]];
        return t
          ? `<div class="focus"><h3><i>${i + 1}</i>${t.title}</h3><p><b>What good looks like</b>${t.good}</p><p><b>Do this every session</b>${t.action}</p>${goal(3)}</div>`
          : `<div class="focus"><h3><i>${i + 1}</i><u class="t"></u></h3><p><b>What good looks like</b>${lines(2)}</p><p><b>Do this every session</b>${lines(1)}</p>${goal(3)}</div>`;
      }).join('');

  const comments = d.comments.length || d.note
    ? `<h2>What my coaches have seen</h2>${d.note ? `<div class="tint note">${esc(d.note)}</div>` : ''}
       ${d.comments.length ? `<div class="two">${d.comments.map(c => `<div class="tint"><b>${esc(c.label)}</b>${esc(c.text)}</div>`).join('')}</div>` : ''}`
    : '';

  return `<section class="plan-sheet"><div class="plan-in">${head('My development plan')}
      <h2>My strongest areas</h2><div class="two">${strengths}</div>
      <h2>${keeper ? 'My four goalkeeper goals' : 'My focus'}</h2><div class="two${keeper ? ' gk' : ''}">${focus}</div>
      <h2>In my words</h2><div class="write"><div>What have I done well this season?${lines(2)}</div><div>What will I do differently?${lines(2)}</div><div>How can my coaches help me?${lines(1)}</div></div>
      <div class="sign"><div>Player</div><div>Parent or carer</div><div>Your coaching team</div><div>Date</div></div></div>${foot}</section>
    <section class="plan-sheet"><div class="plan-in">${head('My role')}
      ${role ? `<h2>What we expect from a ${role[0]}</h2><div class="three">${['With the ball', 'Without the ball', 'When the ball changes hands'].map((t, i) =>
        `<div class="role"><b>${t}</b><ul>${role[i + 1].map(x => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>` : ''}
      ${d.showScores && d.rows.length ? scoreTable(d.rows) : ''}
      ${comments}
      <h2>Halfway check with my coach</h2><div class="check"><span>Date: ______________</span><span>&#9633; On track</span><span>&#9633; Nearly</span><span>&#9633; Needs a new plan</span></div>
      <h2>Notes from the meeting</h2><div class="write">${lines(comments ? 4 : d.showScores ? 6 : 10)}</div></div>${foot}</section>`;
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
