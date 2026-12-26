const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CssMinimizerPlugin = require('css-minimizer-webpack-plugin');
const CopyPlugin = require('copy-webpack-plugin');

module.exports = {
  mode: 'production',
  entry: './js/main.js',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'js/[name].[contenthash].js',
    clean: true,
    module: true,
  },
  experiments: {
    outputModule: true,
  },
  externalsType: 'module',
  externals: {
    'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js': 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js',
    'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js': 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js',
  },
  module: {
    rules: [
      {
        test: /\.css$/,
        use: [MiniCssExtractPlugin.loader, 'css-loader', 'postcss-loader'],
      },
    ],
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: './index.html',
      filename: 'index.html',
      inject: false,
    }),
    new MiniCssExtractPlugin({
      filename: 'css/[name].[contenthash].css',
    }),
    new CopyPlugin({
      patterns: [
        { from: 'public', to: 'public', noErrorOnMissing: true },
        // The service pages load /js/main.js and /js/services/*.js directly
        // (product loader, sidebar, menus). The webpack entry only emits a
        // hashed homepage bundle, so the source js/ tree must ship too or
        // every API-driven section (the whole product catalog) goes dark.
        { from: 'js', to: 'js', noErrorOnMissing: true },
        { from: 'images', to: 'images', noErrorOnMissing: true },
        { from: 'en', to: 'en', noErrorOnMissing: true },
        // Localized mirrors written by scripts/generate-localized-pages.js.
        // noErrorOnMissing: the dirs only exist once translations publish.
        { from: 'th', to: 'th', noErrorOnMissing: true },
        { from: 'la', to: 'la', noErrorOnMissing: true },
        { from: 'fr', to: 'fr', noErrorOnMissing: true },
        // Legacy path stubs (pre-/en URLs + campaign landings) → permanent redirects
        { from: 'lo', to: 'lo', noErrorOnMissing: true },
        { from: 'search', to: 'search', noErrorOnMissing: true },
        { from: 'seo-digital-marketing', to: 'seo-digital-marketing', noErrorOnMissing: true },
        { from: 'digital-business-services-lao-asia', to: 'digital-business-services-lao-asia', noErrorOnMissing: true },
        { from: 'digitizing-business-services-lao-asia', to: 'digitizing-business-services-lao-asia', noErrorOnMissing: true },
        { from: 'digital-marketing-services', to: 'digital-marketing-services', noErrorOnMissing: true },
        { from: 'company', to: 'company', noErrorOnMissing: true },
        { from: 'resources', to: 'resources', noErrorOnMissing: true },
        { from: 'articles', to: 'articles', noErrorOnMissing: true },
        { from: 'checkout', to: 'checkout', noErrorOnMissing: true },
        { from: 'favicon', to: 'favicon', noErrorOnMissing: true },
        { from: 'css', to: 'css', noErrorOnMissing: true },
        { from: 'fonts', to: 'fonts', noErrorOnMissing: true },
        { from: 'forms', to: 'forms', noErrorOnMissing: true },
        { from: 'digital-agency', to: 'digital-agency', noErrorOnMissing: true },
        { from: '404.html', to: '404.html', noErrorOnMissing: true },
        { from: 'google*.html', to: '[name][ext]', noErrorOnMissing: true },
        { from: 'schema.json', to: 'schema.json', noErrorOnMissing: true },
        { from: 'robots.txt', to: 'robots.txt', noErrorOnMissing: true },
        // AdSense crawler (Mediapartners-Google) must find this at the site root.
        // Missing from dist made GitHub Pages omit ads.txt → AdSense "ads.txt not found".
        { from: 'ads.txt', to: 'ads.txt', noErrorOnMissing: false },
        { from: 'sitemap.xml', to: 'sitemap.xml', noErrorOnMissing: true },
        // Image + clean Google sitemaps (must ship for GSC / Google Images)
        { from: 'sitemap-images.xml', to: 'sitemap-images.xml', noErrorOnMissing: true },
        { from: 'sitemap-google.xml', to: 'sitemap-google.xml', noErrorOnMissing: true },
        { from: 'sitemap-index.xml', to: 'sitemap-index.xml', noErrorOnMissing: true },
        { from: 'llms.txt', to: 'llms.txt', noErrorOnMissing: true },
        { from: 'llms-full.txt', to: 'llms-full.txt', noErrorOnMissing: true },
        { from: 'llm.txt', to: 'llm.txt', noErrorOnMissing: true },
        { from: '_headers', to: '[name]', noErrorOnMissing: true },
        { from: '_redirects', to: '[name]', noErrorOnMissing: true },
      ]
    })
  ],
  optimization: {
    minimizer: [
      new CssMinimizerPlugin(),
    ],
  },
};