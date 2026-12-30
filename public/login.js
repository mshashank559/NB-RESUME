import { mountCubesGrid } from './cubes-bg.js';

export function renderLogin(root, api, onSuccess) {
  root.innerHTML = `
  <div class="lg" id="lg">
    <canvas class="lg-cubes" id="lgcubes" aria-hidden="true"></canvas>
    <img class="lg-mark" src="/assets/nb-watermark.png" alt="" aria-hidden="true">
    <aside class="lp">
      <img class="lp-logo" src="/assets/wordmark-white.png" alt="NetBounce Placement LLC">
      <form class="lp-form" id="lgform" autocomplete="on" novalidate>
        <div class="lp-kicker"><span></span>RESUME TRACKER</div>
        <h1 class="lp-h">Welcome back</h1>
        <p class="lp-sub">Sign in to see the resumes waiting on you.</p>
        <label class="lp-lab" for="lgid">I D</label>
        <div class="lp-field"><input class="lp-in" id="lgid" name="email" type="email" placeholder="name@netbounceplacement.com" autocomplete="username" required><i></i></div>
        <div class="lp-lab"><label for="lgpw">P A S S</label><button type="button" class="lp-show" id="lgshow" aria-pressed="false">SHOW</button></div>
        <div class="lp-field"><input class="lp-in" id="lgpw" name="password" type="password" placeholder="Enter password" autocomplete="current-password" required><i></i></div>
        <button class="lp-btn" id="lgbtn" type="submit"><span>LOG IN</span><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
        <div class="lp-err" id="lgerr" role="alert"></div>
      </form>
      <div class="lp-foot">Your dashboard opens for the role Admin gave you.<br>Forgot your password? Ask your Admin.</div>
    </aside>
  </div>`;

  const lg = root.querySelector('#lg');
  const cubes = root.querySelector('#lgcubes');
  if (cubes) mountCubesGrid(cubes, { cellSize: window.innerWidth < 520 ? 84 : window.innerWidth < 900 ? 106 : 136 });
  const pw = root.querySelector('#lgpw');
  root.querySelector('#lgshow').addEventListener('click', (e) => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'HIDE' : 'SHOW';
    e.currentTarget.setAttribute('aria-pressed', show);
  });
  const form = root.querySelector('#lgform');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = root.querySelector('#lgerr'); const btn = root.querySelector('#lgbtn');
    err.textContent = ''; btn.disabled = true; btn.querySelector('span').textContent = 'SIGNING IN';
    try {
      const me = await api('/api/login', { method: 'POST', body: { email: root.querySelector('#lgid').value, password: pw.value } });
      lg.classList.add('lg-out');
      setTimeout(() => onSuccess(me), 250);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false; btn.querySelector('span').textContent = 'LOG IN';
      form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
    }
  });
  setTimeout(() => root.querySelector('#lgid')?.focus(), 50);
}
