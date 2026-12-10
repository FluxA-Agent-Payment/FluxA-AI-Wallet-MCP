for (const block of document.querySelectorAll('pre')) {
  const code = block.querySelector('code');
  if (!code) continue;
  const wrapper = document.createElement('div');
  wrapper.className = 'code-panel';
  const button = document.createElement('button');
  button.className = 'copy';
  button.type = 'button';
  button.textContent = '复制';
  button.setAttribute('aria-label', '复制示例代码');
  block.before(wrapper);
  wrapper.append(button, block);

  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent.trim());
      button.textContent = '已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = '已选中';
    }
    window.setTimeout(() => { button.textContent = '复制'; }, 1700);
  });
}

const sectionLinks = [...document.querySelectorAll('.contents a')];
function syncLink() {
  const target = document.getElementById(location.hash.slice(1));
  if (target) {
    const details = target.closest('details');
    if (details) details.open = true;
  }
  const section = target?.closest('.doc-section')?.id ?? 'quickstart';
  for (const link of sectionLinks) {
    if (link.hash === `#${section}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', syncLink);
syncLink();
