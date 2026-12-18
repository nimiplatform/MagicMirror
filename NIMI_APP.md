# MagicMirror²

MagicMirror² turns your desktop or web screen into a serene black-glass ambient display with live time, upcoming schedule, local weather and 5-day forecast, and rotating compliments — plus an optional on-demand AI Mirror Companion (`MMM-Nimi-Companion`).

## What you can do right away

- **Open immediately without signing in**: Launch MagicMirror² to see the live Clock, Upcoming Schedule, Current Weather, 5-Day Weather Forecast, and Compliments modules rendered in MagicMirror²'s classic high-contrast black-glass layout.
- **Customize your mirror locally**: Hover or select the subtle **Mirror Companion** button in the bottom-right corner and switch to **Mirror Setup** to toggle modules, switch 12/24-hour or analog clock styles, change metric/imperial units, choose a weather city or custom coordinates, add personal agenda events, or export an authentic `config.js`.
- **Generate an AI Mirror Briefing on demand**: Open the **Mirror Companion** drawer and select **Refresh AI Briefing** to stream a calm morning/evening briefing, a personalized mirror reflection note, or module layout suggestions based on your current time, weather, and visible widgets.
- **Optional spoken briefing**: Once a briefing is generated, select **Speak Briefing** to synthesize and listen to a calm read-aloud using your optional voice model slot.

## Setup and sign-in

- Core mirror widgets (Clock, Calendar, Weather, Forecast, Compliments, and Mirror Setup) work immediately without signing in to Nimi.
- AI features (**Mirror Companion Briefing** on the `companion` text slot and optional **Spoken Mirror Briefing** on the `voice` audio synthesis slot) request a Nimi PC Runtime connection only when you trigger them. If disconnected or unconfigured, Nimi Center opens so you can connect or choose a model.

## Data handling and storage

- Mirror preferences, weather location coordinates, module visibility, and personal local agenda entries stay in your browser's local storage on this device. You can export your layout as a standard MagicMirror² `config.js` file at any time.
- Live weather uses public Open-Meteo forecasts and BigDataCloud reverse geocoding directly from the browser (no API key required). If you are offline or network access is restricted, the mirror displays a labeled local preview fallback without blocking startup.
- When you request an AI briefing or spoken playback, only the active mirror summary (current time, locale, weather summary, visible module names, upcoming titles, and your optional prompt) is sent to your configured Nimi Runtime model.

## Limitations

- This managed-web and Hosted Web edition runs MagicMirror²'s browser module engine and built-in default modules (`clock`, `calendar`, `weather`, `compliments`, `alert`, `helloworld`, and `MMM-Nimi-Companion`). Third-party Node.js `node_helper.js` plugins that require raw OS sockets or local hardware GPIO cannot run inside a sandboxed browser environment.
- Custom `.ics` calendar URLs fetched in the browser must allow Cross-Origin Resource Sharing (CORS); local mirror events work offline at all times.

## Help and source

- Upstream project and documentation: https://magicmirror.builders
- Nimi adaptation repository and issue tracker: https://github.com/nimiplatform/MagicMirror/issues
