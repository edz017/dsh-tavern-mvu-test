// 测试解析器对各种"模型写歪了"的容忍度
import { parseUpdateVariable } from './mvu-engine.mjs'

const op = JSON.stringify([{ op: 'replace', path: '/好感度', value: 13 }])

const cases = [
  ['标准格式', `<UpdateVariable><JSONPatch>${op}</JSONPatch></UpdateVariable>`],
  ['标签缺 >', `<UpdateVariable><JSONPatch${op}</JSONPatch></UpdateVariable>`],
  ['没闭合', `<UpdateVariable><JSONPatch>${op}`],
  ['裸 JSON', `<UpdateVariable>${op}</UpdateVariable>`],
  ['带代码围栏', `<UpdateVariable><JSONPatch>\`\`\`json\n${op}\n\`\`\`</JSONPatch></UpdateVariable>`],
  ['尾随说明', `<UpdateVariable><JSONPatch>${op}</JSONPatch>以上是更新</UpdateVariable>`],
  ['标签小写', `<updatevariable><jsonpatch>${op}</jsonpatch></updatevariable>`],
  ['多空格', `<UpdateVariable>  <JSONPatch>  ${op}  </JSONPatch>  </UpdateVariable>`],
  ['真空数组', `<UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>`],
  ['真损坏', `<UpdateVariable><JSONPatch>[{op: replace}]</JSONPatch></UpdateVariable>`],
]

let pass = 0
for (const [name, text] of cases) {
  const r = parseUpdateVariable(text)
  const expectOk = name !== '真损坏'
  const ok = expectOk
    ? (r.found && !r.error && (name === '真空数组' ? r.operations.length === 0 : r.operations.length === 1))
    : (r.found && Boolean(r.error))
  if (ok) pass++
  console.log(
    (ok ? '✔' : '✘') + ' ' + name.padEnd(12) +
    ' | found=' + r.found +
    ' ops=' + r.operations.length +
    ' | ' + (r.error ? r.error.slice(0, 50) : '无错误')
  )
}
console.log('\n通过 ' + pass + '/' + cases.length)
