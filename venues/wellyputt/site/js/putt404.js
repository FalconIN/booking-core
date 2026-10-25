/* WellyPutt - 404 mini-putt easter egg. Drag back from the ball to aim,
   release to putt. Sink it to reveal the way back. */
(function () {
  const canvas = document.getElementById("puttCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  const css = getComputedStyle(document.documentElement);
  const C = {
    lime: css.getPropertyValue("--lime").trim() || "#8dc63f",
    green900: css.getPropertyValue("--green-900").trim() || "#1f3a33",
    green700: "#2f564c",
    line: "rgba(255,255,255,0.14)",
    white: "#fff",
    ink: "#0e1a17",
  };
  const BALL_R = 10, HOLE_R = 16, FRICTION = 0.985, MAXV = 18, STOP = 0.12;
  const start = { x: W / 2, y: H - 46 };
  const hole = { x: W / 2, y: 54 };
  const obstacles = [
    { x: W / 2 - 150, y: H / 2 - 12, w: 120, h: 18 },
    { x: W / 2 + 30, y: H / 2 - 12, w: 120, h: 18 },
  ];
  let ball = { x: start.x, y: start.y, vx: 0, vy: 0 };
  let dragging = false, aim = null, moving = false, won = false, strokes = 0;

  const msg = document.getElementById("puttMsg");
  const putt = document.getElementById("putt");

  function toLocal(e) {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    // felt
    ctx.fillStyle = C.green900;
    ctx.fillRect(0, 0, W, H);
    // subtle stripes
    ctx.fillStyle = "rgba(255,255,255,0.015)";
    for (let i = 0; i < W; i += 40) ctx.fillRect(i, 0, 20, H);
    // border
    ctx.strokeStyle = C.line; ctx.lineWidth = 2; ctx.strokeRect(1, 1, W - 2, H - 2);

    // obstacles
    ctx.fillStyle = C.green700;
    ctx.strokeStyle = C.line;
    obstacles.forEach((o) => { ctx.fillRect(o.x, o.y, o.w, o.h); ctx.strokeRect(o.x, o.y, o.w, o.h); });

    // hole
    ctx.beginPath(); ctx.arc(hole.x, hole.y, HOLE_R, 0, 7); ctx.fillStyle = C.ink; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = C.lime; ctx.stroke();
    // flag
    ctx.strokeStyle = C.white; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hole.x, hole.y); ctx.lineTo(hole.x, hole.y - 30); ctx.stroke();
    ctx.fillStyle = C.lime; ctx.beginPath();
    ctx.moveTo(hole.x, hole.y - 30); ctx.lineTo(hole.x + 18, hole.y - 24); ctx.lineTo(hole.x, hole.y - 18); ctx.fill();

    // aim line
    if (dragging && aim) {
      const dx = ball.x - aim.x, dy = ball.y - aim.y;
      const power = Math.min(Math.hypot(dx, dy), 140);
      ctx.strokeStyle = C.lime; ctx.lineWidth = 3; ctx.setLineDash([6, 6]);
      ctx.beginPath(); ctx.moveTo(ball.x, ball.y);
      ctx.lineTo(ball.x + dx * 1.2, ball.y + dy * 1.2); ctx.stroke();
      ctx.setLineDash([]);
      // power dot
      ctx.fillStyle = `rgba(141,198,63,${0.3 + (power / 140) * 0.7})`;
      ctx.beginPath(); ctx.arc(ball.x + dx * 1.2, ball.y + dy * 1.2, 5, 0, 7); ctx.fill();
    }

    // ball
    if (!won) {
      ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, 7);
      ctx.fillStyle = C.white; ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,0.12)";
      [[-3, -2], [3, -3], [0, 3]].forEach(([ox, oy]) => { ctx.beginPath(); ctx.arc(ball.x + ox, ball.y + oy, 1.3, 0, 7); ctx.fill(); });
    }
  }

  function reflectObstacles() {
    obstacles.forEach((o) => {
      if (ball.x + BALL_R > o.x && ball.x - BALL_R < o.x + o.w && ball.y + BALL_R > o.y && ball.y - BALL_R < o.y + o.h) {
        // resolve on the smaller overlap axis
        const overlapX = Math.min(ball.x + BALL_R - o.x, o.x + o.w - (ball.x - BALL_R));
        const overlapY = Math.min(ball.y + BALL_R - o.y, o.y + o.h - (ball.y - BALL_R));
        if (overlapX < overlapY) { ball.vx *= -0.7; ball.x += ball.vx > 0 ? overlapX : -overlapX; }
        else { ball.vy *= -0.7; ball.y += ball.vy > 0 ? overlapY : -overlapY; }
      }
    });
  }

  function step() {
    if (moving && !won) {
      ball.x += ball.vx; ball.y += ball.vy;
      ball.vx *= FRICTION; ball.vy *= FRICTION;
      // walls
      if (ball.x < BALL_R) { ball.x = BALL_R; ball.vx *= -0.7; }
      if (ball.x > W - BALL_R) { ball.x = W - BALL_R; ball.vx *= -0.7; }
      if (ball.y < BALL_R) { ball.y = BALL_R; ball.vy *= -0.7; }
      if (ball.y > H - BALL_R) { ball.y = H - BALL_R; ball.vy *= -0.7; }
      reflectObstacles();
      const speed = Math.hypot(ball.vx, ball.vy);
      // sink
      if (dist(ball, hole) < HOLE_R - 2 && speed < 6) {
        ball.x = hole.x; ball.y = hole.y; ball.vx = ball.vy = 0; moving = false; winGame();
      } else if (speed < STOP) {
        ball.vx = ball.vy = 0; moving = false;
        if (!won) msg.textContent = `Stroke ${strokes}. ${dist(ball, hole) < 120 ? "So close! Line it up again." : "Give it another whack."}`;
      }
    }
    draw();
    requestAnimationFrame(step);
  }

  function winGame() {
    won = true;
    putt.classList.add("is-won");
    msg.textContent = strokes === 1 ? "Hole in one! 🏌️ You've earned your way back." : `Sunk it in ${strokes}, nice. Head back to the course.`;
  }

  // Pointer controls
  canvas.addEventListener("pointerdown", (e) => {
    if (won || moving) return;
    const p = toLocal(e);
    if (dist(p, ball) < 40) { dragging = true; aim = p; canvas.setPointerCapture(e.pointerId); }
  });
  canvas.addEventListener("pointermove", (e) => { if (dragging) aim = toLocal(e); });
  canvas.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    const p = toLocal(e);
    let vx = (ball.x - p.x) * 0.16, vy = (ball.y - p.y) * 0.16;
    const sp = Math.hypot(vx, vy);
    if (sp < 0.6) { aim = null; return; }
    if (sp > MAXV) { vx = (vx / sp) * MAXV; vy = (vy / sp) * MAXV; }
    ball.vx = vx; ball.vy = vy; moving = true; strokes++; aim = null;
    msg.textContent = "Nice shot…";
  });

  document.getElementById("puttReset").addEventListener("click", () => {
    ball = { x: start.x, y: start.y, vx: 0, vy: 0 };
    won = false; moving = false; strokes = 0;
    putt.classList.remove("is-won");
    msg.textContent = "Drag the ball to aim.";
  });

  step();
})();
