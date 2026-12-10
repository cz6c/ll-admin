module.exports = {
  plugins: {
    "postcss-px-to-viewport-8-plugin": {
      viewportWidth: 375,
      unitPrecision: 5,
      viewportUnit: "vw",
      // vant / toast 用固定 px，避免宽屏把 14px 撑成几十 px、白字难辨
      selectorBlackList: [".ignore-vw", ".van-", /^van-/],
      exclude: [/node_modules/i],
      minPixelValue: 1,
      mediaQuery: false
    }
  }
}
