import './src/platform/random'; // first: noble looks for the random source when it loads
import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
