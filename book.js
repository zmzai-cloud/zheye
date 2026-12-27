'use strict'
const examples = [
  {
    id: 'timing', name: '主动提醒', question: '写作时，折页什么时候提醒我才合适？',
    belief: '写作时不弹窗。所有提醒都等到写完再说。',
    insight: '试用者既不想被打断，又因为太晚想起上周的决定，白写了两页。要不要把“提示”和“弹窗”分开？',
    change: '写作时不弹窗。只有碰到明确的历史决策冲突，才在段落旁留一个小标记，其他提醒等写完再说。',
    test: '试一周段旁标记，记下它帮我避免的返工，以及它打断思路的次数。',
    prompt: '哪些冲突值得在写作当下提醒？你能接受的最轻提示是什么？',
    sources: [
      ['03.02', '试用笔记', '我把所有弹窗都关了', '刚写出一个开头就弹出三条相似笔记。关掉弹窗，再回来看，已经忘了下一句想说什么。'],
      ['03.06', '项目决定', '暂缓全量导入', '旧版文本丢失了谁说了哪句话，先暂停全量导入。等能核对原始发言，再重新评估。'],
      ['03.12', '试用回访', '写到第三页才想起来', '今天又开始写全量导入的方案。写到第三页，才想起上周已经决定暂缓。要是当时能看到那个决定，我会先去看原因。']
    ]
  },
  {
    id: 'voice', name: '对话记忆', question: '收藏了一段 AI 对话，哪些话能算我的观点？',
    belief: '我会挑出想保留的对话。对话末尾的总结可以直接记成我的决定。',
    insight: '你选了“主动的思考搭档”。每天提醒三次是助手后续提出的建议，原话里没有看到你同意这个频率。',
    change: '我会挑出想保留的对话。只把我明确认可的内容记作决定，助手的建议单独保留，并附上发言人和上下文。',
    test: '抽看五段对话，标出哪几句是我的决定，哪几句只是助手给的备选方案。',
    prompt: '一句“好，继续”能说明你认可了哪些内容？什么时候必须再问一次？',
    sources: [
      ['04.03', '对话 · 助手', '两种陪伴方式', 'A 是在你主动查询时才展示相关材料。B 是主动的思考搭档，也会留意未解决的问题和新的反例。'],
      ['04.03', '对话 · 用户', '我选了 B', '我选 B。我经常把一个问题搁置几个月，后来读到了答案，却没有想起来。'],
      ['04.03', '对话 · 助手', '关于提醒频率的提议', '我们可以每天提醒三次，或者只在你回来打开主题时展示新线索。你更喜欢哪一种？']
    ]
  },
  {
    id: 'scope', name: '个人原则', question: '本地优先，是否意味着每件事都能离线做？',
    belief: '笔记要留在本地。断网时，所有操作都应该可以继续。',
    insight: '离线写作和撤回共享有不同的代价。设备可以先保留草稿，但无法在断网时确认远端的访问权限已经改变。',
    change: '笔记要留在本地。离线可读写自己的草稿，涉及共享权限的操作需要联网核实，等待期间明确显示未完成。',
    test: '模拟断网，分别试一次编辑草稿和撤回共享，看看哪些提示会让人误以为操作已经生效。',
    prompt: '哪些操作可以排队，哪些必须在重新联网时由你再次确认？',
    sources: [
      ['05.07', '出差手记', '没有网络的火车上', '隧道里断网了，我还能接着改自己的文稿。下车时就已经写完了。'],
      ['05.11', '协作记录', '一条还没撤回的链接', '断网时我点了撤销共享，以为别人已经看不到内容了。后来才发现请求根本没有发出去。'],
      ['05.14', '设计复盘', '草稿和权限分开处理', '草稿由本机保存。共享链接由远端检查权限，只有收到明确结果后，才能知道链接是否还有效。']
    ]
  }
]
const $ = id => document.getElementById(id)
function node(parent, tag, text, cls = '') {
  const el = document.createElement(tag)
  el.textContent = text
  el.className = cls
  parent.append(el)
  return el
}
function button(parent, label, fn, cls) {
  const b = node(parent, 'button', label, cls)
  b.onclick = fn
  return b
}
const key = id => 'zheye.concept.topics.v1.' + id
const states = new Map()
const fresh = x => ({ versions: [{ text: x.belief, reason: '最初的判断 · 虚构示例' }], decision:'open', note:'' })
let storageBlocked = false
for (const x of examples) {
  let saved
  try {
    const raw = JSON.parse(localStorage.getItem(key(x.id)))
    if (raw && typeof raw.note === 'string' && Array.isArray(raw.versions) && raw.versions.length &&
        raw.versions.every(v => typeof v?.text === 'string' && typeof v.reason === 'string') &&
        ['open','test','keep','changed'].includes(raw.decision)) saved = raw
  } catch { storageBlocked = true }
  states.set(x.id, saved || fresh(x))
}
const labels = {open:'还在考虑', test:'想先试试', keep:'保留原判断', changed:'已更新判断'}
let topic, state
const current = () => state.versions.at(-1).text
function status() {
  $('status').textContent = storageBlocked ? '暂存于本页，请导出留存' : '仅保存在此浏览器'
}
function save() {
  try {
    localStorage.setItem(key(topic.id), JSON.stringify(state))
  } catch { storageBlocked = true }
  status()
}
const dialog = document.querySelector('dialog')
const detail = $('detail')
$('close').onclick = () => dialog.close()
function panel(title, options = []) {
  $('dialogTitle').textContent = title
  detail.replaceChildren()
  $('choices').replaceChildren()
  options.forEach(([label,fn], i) => button($('choices'),label,fn,i === 0 ? 'primary' : ''))
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  $('close').focus()
}
function showSource(i) {
  const [date, kind, title, body] = topic.sources[i]
  panel(title,[['回到主题',()=>dialog.close()]])
  node(detail,'small',date + '  /  ' + kind + '  ·  虚构原文')
  node(detail,'p',body,'quote')
  node(detail,'small','本页推断只基于这三份示例材料。继续查看')
  topic.sources.forEach((src,j) => {
    if (j !== i) button(node(detail,'div',''),src[2]+' ↗',()=>showSource(j),'link')
  })
}
function update(decision, text, reason) {
  if (text && text !== current()) state.versions.push({text,reason})
  state.decision = decision
  save()
  dialog.close()
  render()
  $('history').focus({preventScroll:true})
}
function edit(initial, reason) {
  let field
  panel('写下我现在的认识',[
    ['确认保存',()=> {
      const text = field.value.trim()
      if (!text) { field.focus(); return }
      if (text === current()) { dialog.close(); return }
      update('changed',text,reason)
    }],
    ['取消',()=>dialog.close()]
  ])
  node(detail,'small','确认后生成一个新版本。旧判断和原始材料会保留。')
  field = node(detail,'textarea','')
  field.rows = 5
  field.maxLength = 3000
  field.setAttribute('aria-label','我的新判断')
  field.value = initial
  field.focus()
}
function historyPanel() {
  panel('我的判断 · 版本记录',[['完成',()=>dialog.close()]])
  for (let i=state.versions.length-1;i>=0;i--) {
    const v=state.versions[i]
    const active=i===state.versions.length-1
    node(detail,'small','第 '+(i+1)+' 版  ·  '+ v.reason+(active?'  ·  当前':''))
    node(detail,'p',v.text,active?'rev':'quote')
    if (!active) button(detail,'以这版为起点重新写',()=>edit(v.text,'从第 '+(i+1)+' 版重新整理'),'link')
  }
}
function review() {
  panel('对照两种判断',[
    ['采纳建议',()=>update('changed',topic.change,'采纳示例建议')],
    ['改一改',()=>edit(topic.change,'修改示例建议')],
    ['先试试',()=>update('test')],
    ['保留原判断',()=>update('keep')]
  ])
  node(detail,'small','我现在的认识')
  node(detail,'p',current(),'quote')
  node(detail,'small','折页建议的版本 · 基于最初的虚构示例')
  node(detail,'p',topic.change,'rev')
  node(detail,'small','“先试试”只记录尝试，保留当前判断。')
  node(detail,'p',topic.test)
}
function render() {
  for (const b of $('chapters').children) {
    if (b.dataset.id===topic.id) b.setAttribute('aria-current','page')
    else b.removeAttribute('aria-current')
  }
  $('folio').textContent='思考手记  /  0'+(examples.indexOf(topic)+1)+'　·　'+labels[state.decision]
  $('question').textContent=topic.question
  $('belief').textContent=current()
  $('history').textContent='第 '+state.versions.length+' 版   ·   查看判断记录  ↗'
  $('memo').value=state.note
  $('prompt').textContent=topic.prompt
  $('sources').replaceChildren()
  topic.sources.forEach(([date,kind,title],i)=>{
    const b=button($('sources'),'',()=>showSource(i))
    node(b,'small',date+'　/　'+kind)
    node(b,'strong',title)
  })
  $('insight').textContent=state.decision==='test' ? '待验证的想法　'+topic.test : topic.insight
  const actions=$('actions')
  actions.replaceChildren()
  if (current() !== topic.change) {
    button(actions,state.decision==='open'?'看看修改建议 →':'重新对照建议 →',review,'primary')
    if (state.decision==='open') button(actions,'先试试',()=>update('test'))
    if (state.decision==='test') button(actions,'结束尝试，保留原判断',()=>update('keep'))
  }
  button(actions,'记下想法 ↓',()=>$('memo').focus())
  $('book').hidden=false
  status()
}
function showTopic() {
  dialog.close()
  topic=examples.find(x=>x.id===location.hash.slice(1)) || examples[0]
  state=states.get(topic.id)
  render()
  $('book').classList.remove('enter')
  requestAnimationFrame(()=>$('book').classList.add('enter'))
}
for (const [i,x] of examples.entries()) {
  const b=button($('chapters'),'',()=>{location.hash=x.id})
  b.dataset.id=x.id
  node(b,'span','0'+(i+1))
  b.append(x.name)
}
$('edit').onclick=()=>edit(current(),'手动编辑')
$('history').onclick=historyPanel
$('memo').oninput=e=>{state.note=e.target.value;save()}
$('reset').onclick=()=> {
  panel('重置本题？',[
    ['清除并重置',()=>{state=fresh(topic);states.set(topic.id,state);update('open')}],
    ['取消',()=>dialog.close()]
  ])
  node(detail,'p','这会清除本题在当前浏览器中保存的想法和版本记录。其他两题保持原样。')
}
$('export').onclick=()=>{
  const lines=['# 折页 · 思考手记', '', '交互原型。原始材料与折页建议为虚构示例。', '']
  for (const x of examples) {
    const s=states.get(x.id)
    lines.push('## '+x.question, '', '状态 / '+labels[s.decision], '', '### 我的判断', '')
    s.versions.forEach((v,i)=>lines.push('第 '+(i+1)+' 版 · '+v.reason, '', v.text, ''))
    lines.push('### 留给下次的想法','',s.note || '暂未记录','','### 折页的观察（示例）','',x.insight,'',x.change,'')
    if (s.decision==='test') lines.push('待验证　'+x.test,'')
    lines.push('### 虚构材料','')
    for (const [date,kind,title,body] of x.sources) lines.push('- '+date+' '+kind+'《'+title+'》　'+body)
    lines.push('')
  }
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/markdown;charset=utf-8'}))
  a.download='折页-思考手记.md'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
window.addEventListener('hashchange',showTopic)
showTopic()
