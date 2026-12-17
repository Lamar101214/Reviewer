const TRACKS = [
  { title: 'All Caps', artist: 'Madvillain', src: '/audio/AllCaps.mp3' },
  { title: 'Cold Shoulder', artist: 'Drake', src: '/audio/ColdShoulder.mp3' },
  { title: 'Faded Off', artist: 'Hev Abi', src: '/audio/FadedOff.mp3' },
  { title: 'Scientist & Engineer', artist: 'Killer Mike', src: '/audio/Scientist&Engineer.mp3' },
  { title: 'Hong Kong', artist: 'The Weeknd', src: '/audio/HongKong.mp3' }
];

const STORAGE_KEY_VOLUME = 'syntax3b_player_volume';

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
  });

  loadTrack(0);
}