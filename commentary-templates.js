const RUN_TEMPLATES = {
  0: [
    "{batter} makes no runs from {bowler}'s delivery, so the batting side's total stays unchanged on this ball.",
    "A dot ball for {batter}: {bowler}'s delivery yields no runs, leaving the innings total unchanged."
  ],
  1: [
    "{batter} takes a single from {bowler}'s delivery, adding one run to the batting side's total.",
    "One run for {batter} off {bowler}; the batting side adds a single to its total from this delivery."
  ],
  2: [
    "{batter} adds two runs off {bowler}'s delivery, moving the batting side's total up by two.",
    "Two runs for {batter} from {bowler}; the delivery adds two to the innings total."
  ],
  3: [
    "Three runs for {batter} off {bowler}, with the batting side adding three to the total from this delivery.",
    "{batter} collects three runs against {bowler}; the innings total increases by three from the delivery."
  ],
  4: [
    "Four runs for {batter} from {bowler}'s delivery, adding four to the batting side's total.",
    "{batter} scores four off {bowler}; the batting side's total moves up by four on this ball."
  ],
  6: [
    "Six runs for {batter} from {bowler}'s delivery, adding six to the batting side's total.",
    "{batter} scores six off {bowler}; the batting side's total moves up by six on this ball."
  ]
};

const WICKET_TEMPLATES = [
  "A wicket falls as {batter} is out on a delivery from {bowler}; the innings loses one wicket.",
  "Wicket! {batter} is dismissed on {bowler}'s delivery, and the bowling side claims a wicket."
];

const EXTRA_TEMPLATES = {
  wide: [
    "Wide from {bowler}; {extras} is added to the batting side's total while {batter} is at the crease.",
    "A wide is called on {bowler}'s delivery, giving {batter}'s side {extras}."
  ],
  "no-ball": [
    "No-ball from {bowler}; {extras} is added to the batting side's total while {batter} faces the delivery.",
    "A no-ball is called on {bowler}'s delivery, giving {batter}'s side {extras}."
  ]
};

function createCommentary(ball, random = Math.random) {
  const extras = `${ball.extras} extra run${ball.extras === 1 ? "" : "s"}`;
  const values = { batter: ball.batter, bowler: ball.bowler, extras, runs: ball.runs };
  const templates = ball.isWicket
    ? WICKET_TEMPLATES
    : EXTRA_TEMPLATES[ball.extraType] || RUN_TEMPLATES[ball.runs];
  const template = templates
    ? templates[Math.floor(random() * templates.length)]
    : `{batter} adds {runs} runs from {bowler}'s delivery, increasing the batting side's total by {runs}.`;
  return template.replace(/\{([a-z]+)\}/g, (_, name) => values[name]);
}

module.exports = createCommentary;
