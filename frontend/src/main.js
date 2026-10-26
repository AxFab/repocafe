import { createApp } from 'vue';
import App from './App.vue';
// Self-hosted webfonts — must come before style.css, which uses the families they declare.
// Bundled on purpose: the app makes no network calls (see assets/fonts/README.md).
import './assets/fonts/fonts.css';
import './style.css';

createApp(App).mount('#app');
