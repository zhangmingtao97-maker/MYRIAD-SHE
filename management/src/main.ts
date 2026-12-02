import { createApp } from 'vue';
import AdminShell from './AdminShell.vue';
import garamondFont from '../../miniprogram/fonts/AppleGaramond.woff2?url';
import sourceHanSerifFont from '../../miniprogram/fonts/SourceHanSerifCN-Regular.woff2?url';
import loginSongFont from './assets/SourceHanSerifCN-Login.woff2?url';
import { loginSongUnicodeRange } from './assets/login-font-range';
import './login.css';

const brandFonts = document.createElement('style');
brandFonts.textContent = `
  @font-face {
    font-family: "MYRIAD Garamond";
    src: url("${garamondFont}") format("woff2");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "MYRIAD Song";
    src: url("${sourceHanSerifFont}") format("woff2");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: "MYRIAD Login Song";
    src: url("${loginSongFont}") format("woff2");
    font-style: normal;
    font-weight: 400;
    font-display: swap;
    unicode-range: ${loginSongUnicodeRange};
  }
`;
document.head.append(brandFonts);

createApp(AdminShell).mount('#app');
