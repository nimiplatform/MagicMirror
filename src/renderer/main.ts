import '@fontsource/roboto/100.css';
import '@fontsource/roboto/300.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import '@fontsource/roboto-condensed/300.css';
import '@fontsource/roboto-condensed/400.css';
import '@fontsource/roboto-condensed/700.css';
import '../../css/main.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import 'animate.css/animate.min.css';
import 'weathericons/css/weather-icons.css';
import 'weathericons/css/weather-icons-wind.css';
import './mirror-nimi.css';

import { loadMirrorSettings, type MirrorSettings } from '../mirror/config';
import { MagicMirrorBrowserRuntime } from '../mirror/runtime';
import { CompanionDrawerController } from '../nimi/companion-drawer';
import { registerMmmNimiCompanionModule } from '../nimi/mmm-nimi-companion';

async function bootstrapMagicMirrorApp(): Promise<void> {
  const initialSettings: MirrorSettings = loadMirrorSettings();
  const runtime = new MagicMirrorBrowserRuntime(initialSettings);
  registerMmmNimiCompanionModule();

  await runtime.start(initialSettings);

  const uiMount = document.getElementById('nimi-mirror-ui');
  if (uiMount) {
    new CompanionDrawerController({
      mountRoot: uiMount,
      getSettings: () => runtime.getSettings(),
      getContextSnapshot: () => runtime.collectContextSnapshot(),
      onApplySettings: async (nextSettings) => {
        await runtime.start(nextSettings);
      },
    });
  }
}

void bootstrapMagicMirrorApp();
