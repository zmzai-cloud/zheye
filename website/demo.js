const find = selector => document.querySelector(selector)
const demo = find('.window')
const compact = matchMedia('(max-width:700px)')
const panel = find('.toggle')
const sidebar = find('#sidebar')
const samples = [
  ['在杭州只有一个早晨，怎么安排？', '06:30 从断桥出发，沿白堤往西走。07:20 到平湖秋月吃早餐，08:10 沿孤山南路走到西泠桥。[1] 出门前记得带上相机和折叠伞。[2]'],
  ['下雨了去哪里？', '到平湖秋月后，可以在廊下听雨。[1] 记得提前把折叠伞放进包里。[2]'],
  ['出门要带什么？', '相机和备用电池、速写本和铅笔，再带一壶水和一把折叠伞。[2] 在平湖秋月吃早餐时，正好可以画下对岸的山。[1]']
]

function showAnswers(open) {
  demo.classList.toggle('noAsk', !open)
  panel.setAttribute('aria-expanded', String(open))
  panel.lastChild.textContent = open && compact.matches ? '看笔记' : '问 AI'
}
panel.onclick = () => showAnswers(demo.classList.contains('noAsk'))
find('.close').onclick = () => { showAnswers(false); panel.focus() }
sidebar.onclick = () => {
  sidebar.setAttribute('aria-expanded', String(!demo.classList.toggle('noRail')))
}
compact.onchange = () => showAnswers(!compact.matches)
showAnswers(!compact.matches)

function openPage(id, fromRail) {
  if (compact.matches) showAnswers(false)
  const page = document.getElementById(id)
  document.querySelectorAll('article').forEach(item => { item.hidden = item !== page })
  document.querySelectorAll('.pages button').forEach(item => {
    item.setAttribute('aria-pressed', String(item.dataset.page === id))
  })
  find('#title').textContent = page.querySelector('h2').textContent
  const paper = find('.paper')
  paper.scrollTop = 0
  if (!fromRail) paper.focus({ preventScroll: true })
}
demo.addEventListener('click', event => {
  const button = event.target.closest('[data-page]')
  if (button) openPage(button.dataset.page, button.closest('.pages'))
})

function ask(index) {
  const [question, answer] = samples[index]
  find('.question').textContent = question
  const result = find('.answer')
  result.replaceChildren(find('.askTitle svg').cloneNode(true))
  for (const part of answer.split(/(\[[12]\])/)) {
    if (part === '[1]' || part === '[2]') {
      const cite = document.createElement('button')
      cite.textContent = part
      cite.dataset.page = part === '[1]' ? 'route' : 'list'
      cite.title = '查看' + document.querySelector('#' + cite.dataset.page + ' h2').textContent
      cite.setAttribute('aria-label', part + ' ' + cite.title)
      result.append(cite)
    } else result.append(part)
  }
  const options = find('#questions')
  options.replaceChildren()
  samples.forEach(([text], i) => {
    if (i === index) return
    const button = document.createElement('button')
    button.textContent = text
    button.onclick = () => {
      ask(i)
      find('#questions button').focus({ preventScroll: true })
    }
    options.append(button)
  })
  find('#answers').scrollTop = 0
}
ask(0)

const dialog = find('dialog')
const video = find('video')
find('#play').onclick = () => {
  dialog.showModal()
  video.play().catch(() => { video.controls = true })
}
find('dialog button').onclick = () => dialog.close()
dialog.onclick = event => { if (event.target === dialog) dialog.close() }
dialog.onclose = () => video.pause()
