const nodeExternals = require('webpack-node-externals');
const { RunScriptWebpackPlugin } = require('run-script-webpack-plugin');

module.exports = function (options, rspack) {
  return {
    ...options,
    entry: ['@rspack/core/hot/poll?1000', options.entry],
    // Rspack can't poll for updates in an ES module bundle, and Node.js needs
    // the `.cjs` extension to load a CommonJS one in an ESM project.
    output: {
      filename: 'main.cjs',
      hotUpdateChunkFilename: '[id].[fullhash].hot-update.cjs',
      // Otherwise, the application loads hot updates left over from an earlier run.
      clean: true,
    },
    externals: [
      nodeExternals({
        allowlist: ['@rspack/core/hot/poll?1000'],
      }),
    ],
    externalsPresets: { node: true },
    plugins: [
      ...options.plugins,
      new rspack.HotModuleReplacementPlugin(),
      new RunScriptWebpackPlugin({ name: 'main.cjs', autoRestart: false }),
    ],
  };
};
