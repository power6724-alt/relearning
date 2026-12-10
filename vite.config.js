import { cpSync, readFile } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * PDF를 그리는 부품(pdf.js)이 필요할 때만 내려받는 보조 파일을 `/pdfjs/` 주소로 내준다.
 *   cmaps, standard_fonts — 글꼴이 박혀 있지 않은 PDF(옛 한글 문서 등)의 글자를 그릴 때
 *   wasm, iccs            — 흑백 스캔본·JPEG2000 그림, 인쇄용 색을 풀 때
 * pdf.js는 "폴더 주소 + 정해진 파일 이름"으로 찾으므로 파일 이름을 바꾸면 안 된다.
 * 개발 중에는 node_modules에서 바로 내주고, 빌드할 때는 dist/pdfjs/로 복사한다(3.4MB, 필요한 파일만 내려받음).
 */
function pdfjsAssets({ urlDir = 'pdfjs', dirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] } = {}) {
  const pkgDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
  const types = { '.wasm': 'application/wasm', '.js': 'text/javascript', '.ttf': 'font/ttf' }
  let outDir = null
  return [
    {
      name: 'pdfjs-assets:serve',
      apply: 'serve',
      configureServer(server) {
        const prefix = `${server.config.base}${urlDir}/`
        server.middlewares.use((req, res, next) => {
          const pathname = decodeURIComponent((req.url || '').split('?')[0])
          if (!pathname.startsWith(prefix)) return next()
          const [dir, name, ...more] = pathname.slice(prefix.length).split('/')
          // 없는 파일에는 진짜 404를 준다. 그러지 않으면 개발 서버가 index.html을 대신 보내서 pdf.js가 헷갈린다.
          const notFound = () => {
            res.statusCode = 404
            res.end('Not found')
          }
          if (more.length || !dirs.includes(dir) || !/^[\w.-]+$/.test(name || '') || name.includes('..')) return notFound()
          readFile(join(pkgDir, dir, name), (err, buf) => {
            if (err) return notFound()
            res.setHeader('Content-Type', types[extname(name)] || 'application/octet-stream')
            res.setHeader('Cache-Control', 'no-cache')
            res.end(buf)
          })
        })
      },
    },
    {
      name: 'pdfjs-assets:build',
      apply: 'build',
      configResolved(config) {
        outDir = resolve(config.root, config.build.outDir)
      },
      closeBundle() {
        for (const dir of dirs) cpSync(join(pkgDir, dir), join(outDir, urlDir, dir), { recursive: true })
      },
    },
  ]
}

// Vite 설정 — https://vite.dev/config/
// 같은 와이파이의 태블릿에서 열 때는 `npm run dev:tablet`(= vite --host)을 쓴다.
//
// 포트(주소 끝 번호)를 리러닝 전용으로 고정한다: 개발 5180, 미리보기 4180.
// 이 컴퓨터의 다른 Vite 프로젝트가 흔히 쓰는 5173과 겹치지 않게 하고,
// 이미 쓰이고 있으면 다른 번호로 몰래 바꾸지 않고 오류를 내서, 태블릿에 저장한 주소가 늘 같게 한다.
export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  optimizeDeps: {
    // 개발 서버가 켜질 때 pdf.js를 미리 묶어 둔다. 그러지 않으면 PDF를 처음 여는 순간 화면이 한 번 새로고침된다.
    include: ['pdfjs-dist/legacy/build/pdf.mjs'],
  },
  server: {
    port: 5180,
    strictPort: true,
    fs: {
      // 개발 서버(특히 dev:tablet)가 다른 기기에 내보내지 않을 파일.
      // 이 목록을 쓰면 Vite 기본 목록이 통째로 바뀌므로 기본값(.env 등)도 함께 적는다.
      // screenshots/에는 실제 학생 이름이 보인다. '**/screenshots/**' 모양 그대로 써야 막힌다.
      // 학생 명단 같은 개인정보 파일을 이 폴더에 둘 일이 생기면 여기에도 추가한다.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12,pfx,cer,der}',
        '.npmrc',
        '.yarnrc.yml',
        '**/.git/**',
        '**/hilearning-ref/**', // 참고 자료(안내서·캡처): 개발 서버가 내보내지 않는다
        '**/screenshots/**',
      ],
    },
  },
  preview: {
    port: 4180,
    strictPort: true,
  },
  build: {
    // pdf.js 묶음이 500kB를 조금 넘는다(판서 화면을 열 때만 내려받음). 경고만 끈다.
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // pdf.js 워커 파일(.mjs)을 .js 이름으로 내보낸다.
        // 호스팅이 .mjs를 자바스크립트로 보내 주지 않으면 워커가 시작되지 않기 때문이다.
        assetFileNames: (info) =>
          (info.names?.[0] || '').endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]',
      },
    },
  },
})
