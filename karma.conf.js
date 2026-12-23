// Pruebas unitarias. En CI genera cobertura en lcov y cobertura (formatos que leen Sonar y los pipelines).
module.exports = (config) => {
  const ci = process.env.CI === 'true';
  config.set({
    basePath: '',
    frameworks: ['jasmine'],
    plugins: [
      require('karma-jasmine'),
      require('karma-chrome-launcher'),
      require('karma-jasmine-html-reporter'),
      require('karma-coverage'),
    ],
    reporters: ci ? ['progress', 'coverage'] : ['progress', 'kjhtml'],
    browsers: [ci ? 'ChromeHeadlessCI' : 'Chrome'],
    customLaunchers: {
      ChromeHeadlessCI: { base: 'ChromeHeadless', flags: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] },
    },
    coverageReporter: {
      dir: require('path').join(__dirname, 'coverage'),
      subdir: '.',
      reporters: [{ type: 'text-summary' }, { type: 'lcovonly' }, { type: 'cobertura' }],
      check: { global: { statements: 58, branches: 47, functions: 59, lines: 59 } },
    },
  });
};
