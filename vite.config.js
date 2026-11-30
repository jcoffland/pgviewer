import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'
import {viteStaticCopy} from 'vite-plugin-static-copy'
import {fileURLToPath} from 'node:url'
import {dirname, resolve} from 'node:path'
import {readFileSync} from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const cesiumSrc = 'node_modules/cesium/Build/Cesium'
const pkg = JSON.parse(readFileSync(resolve(here, 'package.json'), 'utf8'))

export default defineConfig({
  plugins: [
    vue(),
    viteStaticCopy({
      targets: [
        {src: cesiumSrc + '/Workers',    dest: 'cesium'},
        {src: cesiumSrc + '/Assets',     dest: 'cesium'},
        {src: cesiumSrc + '/Widgets',    dest: 'cesium'},
        {src: cesiumSrc + '/ThirdParty', dest: 'cesium'},
      ],
    }),
  ],
  define: {
    CESIUM_BASE_URL:    JSON.stringify('/cesium'),
    __PGVIEW_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {'@': resolve(here, 'src')},
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
  server: {port: 5197},
})
