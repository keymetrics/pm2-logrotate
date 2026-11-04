// Writes CHUNK bytes to stdout and stderr every INTERVAL ms
var CHUNK = parseInt(process.env.CHUNK || '2048');
var INTERVAL = parseInt(process.env.INTERVAL || '200');
var line = 'x'.repeat(CHUNK - 1) + '\n';

setInterval(function () {
  process.stdout.write(line);
  process.stderr.write(line);
}, INTERVAL);
