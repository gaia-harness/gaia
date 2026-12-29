import {reactRouter} from '@react-router/dev/vite';
import {defineConfig} from 'vite';
import {reactCompiler} from '../../react-compiler.config.ts';

export default defineConfig({
  build: {emptyOutDir: true},
  plugins: [reactRouter(), reactCompiler],
  resolve: {tsconfigPaths: true},
});
