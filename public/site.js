// Fills in the product name, business details and footer on every page from your .env settings.
{
  const foot = document.createElement('footer');
  foot.className = 'foot';
  foot.innerHTML = '<nav><a href="/">Home</a><a href="/app">Open the app</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/refunds">Refunds</a></nav><p data-cfg="legal"></p>';
  document.body.appendChild(foot);

  fetch('/api/config').then((r) => r.json()).then((c) => {
    const vals = {
      appName: c.appName,
      price: c.price,
      dailyLimit: String(c.dailyLimit),
      businessName: c.businessName || c.appName,
      contactEmail: c.contactEmail,
      refundDays: c.refundDays,
      updated: c.updated,
      legal: `© ${new Date().getFullYear()} ${c.businessName || c.appName}${c.abn ? ' · ABN ' + c.abn : ''}${c.contactEmail ? ' · ' + c.contactEmail : ''}`,
    };
    for (const el of document.querySelectorAll('[data-cfg]')) {
      const v = vals[el.dataset.cfg];
      if (v) el.textContent = v;
    }
    for (const a of document.querySelectorAll('a[data-mail]')) if (c.contactEmail) a.href = 'mailto:' + c.contactEmail;
    if (document.title.includes('{app}')) document.title = document.title.replace('{app}', c.appName);
  }).catch(() => {});
}
