const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const distDir = path.join(__dirname, 'dist');
const mimeTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  let urlPath = req.url.split('?')[0];

  if (urlPath === '/api/v1/projects') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      projects: [
        {
          project_id: 101,
          project_name: 'Liputan Lapangan Eksklusif 01',
          resolution: '1080p',
          media_aroll: [{ duration: 185 }],
          created_at: '2026-11-01T10:00:00Z',
          updated_at: '2026-11-09T08:30:00Z'
        },
        {
          project_id: 102,
          project_name: 'Wawancara Direktur Sinematografi',
          resolution: '720p',
          media_aroll: [{ duration: 420 }],
          created_at: '2026-11-02T14:20:00Z',
          updated_at: '2026-11-08T16:45:00Z'
        },
        {
          project_id: 103,
          project_name: 'Komersial Produk Kopi 15 Detik',
          resolution: '1:1',
          media_aroll: [{ duration: 15 }],
          created_at: '2026-11-05T09:15:00Z',
          updated_at: '2026-11-07T11:10:00Z'
        }
      ]
    }));
  }

  let filePath = path.join(distDir, urlPath === '/' ? 'preview-dashboard.html' : urlPath);
  if (!fs.existsSync(filePath)) {
    filePath = path.join(distDir, 'preview-dashboard.html');
  }
  const ext = path.extname(filePath);
  const contentType = mimeTypes[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end('Error loading file');
    } else {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content, 'utf-8');
    }
  });
});

const PORT = 4178;
server.listen(PORT, async () => {
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const outDir = path.join(__dirname, 'screenshots');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);

  const viewports = [
    { width: 1440, height: 900, suffix: '1440' },
    { width: 1024, height: 768, suffix: '1024' },
    { width: 390, height: 844, suffix: '390' }
  ];

  for (const vp of viewports) {
    const fileName = `dashboard-view-${vp.suffix}.png`;
    const outPath = path.join(outDir, fileName);
    const args = [
      '--headless',
      '--disable-gpu',
      `--window-size=${vp.width},${vp.height}`,
      `--screenshot=${outPath}`,
      `http://localhost:${PORT}/preview-dashboard.html`
    ];
    await new Promise((resolve) => {
      const proc = spawn(edgePath, args);
      proc.on('close', () => resolve());
    });
    console.log(`Saved ${fileName}`);
  }

  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});
