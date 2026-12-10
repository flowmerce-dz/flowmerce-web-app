import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.flowmerce.app',
  appName: 'Flowmerce',
  webDir: 'out',           // dossier fallback, pas vraiment utilisé
  server: {
    url: 'https://www.flowmerce-dz.com/',
    cleartext: false,
    androidScheme: 'https'
  }
};

export default config;