if (location.protocol === 'file:') {
  document.documentElement.classList.add('file-preview');
  window.addEventListener('DOMContentLoaded', () => {
    const notice = document.getElementById('service-notice');
    notice.hidden = false;
    notice.textContent = '当前为界面预览。使用录音和笔记功能，请双击项目根目录的「启动听着呢.cmd」，它会自动打开完整网站。';
    document.getElementById('service-status').textContent = '界面预览';
    document.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = true; });
  });
} else {
  const script = document.createElement('script');
  script.type = 'module'; script.src = new URL('./app.js', document.currentScript.src).href;
  document.head.append(script);
}
