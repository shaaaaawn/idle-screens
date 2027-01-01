// What the published format does today with fields it does not have yet.
//   npm i --no-save @idle-screens/schema@3.25.1   (in an empty folder)
//   node format-check.mjs
import { validateSpec } from '@idle-screens/schema';

const spec = (edit) => {
  const s = {
    schemaVersion: 1, id: 'check', label: 'Check',
    background: { type: 'solid', color: '#101010' },
    groups: { g: { opacity: 1 } },
    layers: [{ count: 1, group: 'g', sprite: { kind: 'circle', radius: [0.1, 0.1], color: '#ffffff' }, alpha: [1, 1], motion: { type: 'static' } }],
  };
  edit(s);
  return s;
};
const cases = {
  'nothing new (control)': [() => {}, true],
  'groups.g.clip is accepted with a warning': [(s) => { s.groups.g.clip = { path: 'M-1 -1H1V1H-1Z' }; }, true, /clip/],
  'layer shadow is accepted with a warning': [(s) => { s.layers[0].shadow = { blur: 0.1, color: '#ffffff' }; }, true, /shadow/],
  'blend soft-light is refused': [(s) => { s.layers[0].blend = 'soft-light'; }, false],
  'blend overlay is refused': [(s) => { s.layers[0].blend = 'overlay'; }, false],
  'blend color-dodge is refused': [(s) => { s.layers[0].blend = 'color-dodge'; }, false],
};
let bad = 0;
for (const [name, [edit, valid, warns]] of Object.entries(cases)) {
  const r = validateSpec(spec(edit));
  const ok = r.valid === valid && (!warns || warns.test(JSON.stringify(r)));
  if (!ok) bad++;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`);
  if (!ok) console.log(JSON.stringify(r, null, 2));
}
process.exitCode = bad ? 1 : 0;
