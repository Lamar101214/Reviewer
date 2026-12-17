const TRACKS = [
  { title: 'All Caps', artist: 'Madvillain', src: '/audio/AllCaps.mp3' },
  { title: 'Cold Shoulder', artist: 'Drake', src: '/audio/ColdShoulder.mp3' },
  { title: 'Faded Off', artist: 'Hev Abi', src: '/audio/FadedOff.mp3' },
  { title: 'Scientist & Engineer', artist: 'Killer Mike', src: '/audio/Scientist&Engineer.mp3' },
  { title: 'Hong Kong', artist: 'The Weeknd', src: '/audio/HK.mp3' },
  { title: 'Ice Coffee or Mango Shake', artist: 'Hev Abi', src: '/audio/IceCoffeeOrMangoShake.mp3' },
  { title: 'Summer Crush', artist: 'HELMERRY', src: '/audio/SummerCrush.mp3' },
  { title: 'Residuals', artist: 'Chris Brown', src: '/audio/Residuals.mp3' },
  { title: 'We On Go', artist: 'BIA', src: '/audio/WeOnGo.mp3' },
  { title: 'Cinderella', artist: 'Mac Miller', src: '/audio/Cinderella.mp3' },
  { title: 'Luther', artist: 'Kendrick Lamar', src: '/audio/Luther.mp3' },
  { title: 'Nokia', artist: 'Drake', src: '/audio/Nokia`.mp3' },
  { title: 'Timeless', artist: 'The Weeknd', src: '/audio/Timeless.mp3' },
  { title: 'City Girls', artist: 'Chris Brown', src: '/audio/CityGirls.mp3' },
  { title: 'Para Sa Streets', artist: 'Hev Abi', src: '/audio/ParaSaStreets.mp3' },
  { title: 'Aint in La', artist: 'Adela', src: '/audio/AintInLa.mp3' }
];

const STORAGE_KEY_VOLUME = 'syntax3b_player_volume';
const STORAGE_KEY_POSITION = 'syntax3b_player_position';

export function initMusicPlayer() {
  const player = document.getElementById('music-player');
  const audio = document.getElementById('mp-audio');
  const titleEl = document.getElementById('mp-title');
  const artistEl = document.getElementById('mp-artist');
  const discEl = document.getElementById('mp-disc');
  const playBtn = document.getElementById('mp-play');
  const prevBtn = document.getElementById('mp-prev');
  const nextBtn = document.getElementById('mp-next');
  const volumeEl = document.getElementById('mp-volume');
  const toggleBtn = document.getElementById('mp-toggle');

  if (!player || !audio || TRACKS.length === 0) return;

  let currentIndex = 0;
  let isDragging = false;
  let offsetX = 0;
  let offsetY = 0;

  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
  }

  function applyPosition(left, top) {
    const rect = player.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);

    const x = clamp(left, 8, maxLeft);
    const y = clamp(top, 8, maxTop);

    player.style.left = `${x}px`;
    player.style.top = `${y}px`;
    player.style.right = 'auto';
    player.style.bottom = 'auto';
    return { x, y };
  }

  function loadTrack(index) {
    currentIndex = (index + TRACKS.length) % TRACKS.length;
    const track = TRACKS[currentIndex];
    audio.src = track.src;
    titleEl.textContent = track.title;
    artistEl.textContent = track.artist;
  }

  function updatePlayUI(isPlaying) {
    playBtn.textContent = isPlaying ? '⏸' : '▶';
    discEl.classList.toggle('is-spinning', isPlaying);
  }

  // Restore saved volume
  try {
    const savedVol = localStorage.getItem(STORAGE_KEY_VOLUME);
    if (savedVol !== null) {
      audio.volume = Number(savedVol);
      volumeEl.value = savedVol;
    } else {
      audio.volume = 0.5;
    }
  } catch {
    audio.volume = 0.5;
  }

  // Restore saved position
  try {
    const savedPos = JSON.parse(localStorage.getItem(STORAGE_KEY_POSITION));
    if (savedPos && typeof savedPos.x === 'number' && typeof savedPos.y === 'number') {
      applyPosition(savedPos.x, savedPos.y);
    }
  } catch {
    // Ignore storage errors
  }

  // Drag handlers (mouse & touch via Pointer Events)
  player.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, input, select, a')) return;

    const rect = player.getBoundingClientRect();
    isDragging = true;
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;

    player.classList.add('is-dragging');
    player.setPointerCapture(e.pointerId);
  });

  player.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    applyPosition(e.clientX - offsetX, e.clientY - offsetY);
  });

  function stopDrag(e) {
    if (!isDragging) return;
    isDragging = false;
    player.classList.remove('is-dragging');

    if (e.pointerId !== undefined && player.hasPointerCapture(e.pointerId)) {
      player.releasePointerCapture(e.pointerId);
    }

    const rect = player.getBoundingClientRect();
    try {
      localStorage.setItem(
        STORAGE_KEY_POSITION,
        JSON.stringify({ x: rect.left, y: rect.top })
      );
    } catch {
      // Ignore storage errors
    }
  }

  player.addEventListener('pointerup', stopDrag);
  player.addEventListener('pointercancel', stopDrag);

  window.addEventListener('resize', () => {
    if (player.style.left && player.style.top) {
      const rect = player.getBoundingClientRect();
      applyPosition(rect.left, rect.top);
    }
  });

  playBtn.addEventListener('click', () => {
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  });

  prevBtn.addEventListener('click', () => {
    const wasPlaying = !audio.paused;
    loadTrack(currentIndex - 1);
    if (wasPlaying) audio.play().catch(() => {});
  });

  nextBtn.addEventListener('click', () => {
    const wasPlaying = !audio.paused;
    loadTrack(currentIndex + 1);
    if (wasPlaying) audio.play().catch(() => {});
  });

  audio.addEventListener('play', () => updatePlayUI(true));
  audio.addEventListener('pause', () => updatePlayUI(false));
  audio.addEventListener('ended', () => {
    loadTrack(currentIndex + 1);
    audio.play().catch(() => {});
  });

  volumeEl.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    audio.volume = val;
    try {
      localStorage.setItem(STORAGE_KEY_VOLUME, String(val));
    } catch {
      // Ignore storage errors
    }
  });

  toggleBtn.addEventListener('click', () => {
    const minimized = player.classList.toggle('is-minimized');
    toggleBtn.textContent = minimized ? '+' : '—';

    // Re-clamp so expanding never pushes it off-screen
    if (player.style.left && player.style.top) {
      const rect = player.getBoundingClientRect();
      applyPosition(rect.left, rect.top);
    }
  });

  loadTrack(0);
}