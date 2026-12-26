(() => {
  const retryBtn = document.getElementById('retryBtn');
  const btnText = document.getElementById('btnText');
  const refreshIcon = document.getElementById('refreshIcon');

  function tryReconnect() {
    if (!retryBtn || !btnText || !refreshIcon) return;

    retryBtn.disabled = true;
    btnText.textContent = 'Checking connection...';
    refreshIcon.style.animation = 'spin 1s linear infinite';

    fetch('/api/health', { method: 'HEAD', cache: 'no-store' })
      .then((res) => {
        if (res && res.ok) {
          window.location.reload();
        } else {
          throw new Error('Server not ready');
        }
      })
      .catch(() => {
        window.setTimeout(() => {
          retryBtn.disabled = false;
          btnText.textContent = 'Try Reconnecting';
          refreshIcon.style.animation = '';
        }, 1000);
      });
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', tryReconnect);
  }

  window.addEventListener('online', () => {
    window.location.reload();
  });
})();
