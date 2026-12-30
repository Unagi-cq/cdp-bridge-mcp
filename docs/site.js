const command = document.querySelector('#cmd')
const copy = document.querySelector('#copy')
const clients = document.querySelectorAll('[aria-pressed]')
const commands = [command.textContent, 'codex mcp add cdp-bridge -- uvx cdp-bridge==0.1.28']
clients.forEach((button, index) => {
  button.onclick = () => {
    clients.forEach(client => client.setAttribute('aria-pressed', client === button))
    command.textContent = commands[index]
    copy.textContent = '复制命令'
  }
})
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(command.textContent)
    copy.textContent = '已复制 ✓'
    setTimeout(() => { copy.textContent = '复制命令' }, 2000)
  } catch {
    const range = document.createRange()
    range.selectNodeContents(command)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
    copy.textContent = '请手动复制'
  }
}
