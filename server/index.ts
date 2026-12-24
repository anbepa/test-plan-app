import { createApp } from './app';

const port = Number(process.env['PORT'] || 3000);
const server = createApp().listen(port, () => console.log(`API en http://localhost:${port}`));

// Al apagar el contenedor se terminan las peticiones en curso.
process.on('SIGTERM', () => server.close(() => process.exit(0)));
