/**
 * 小程序入口
 * 职责：初始化云开发环境、维护全局状态
 */
const { ENV_ID, IS_PLACEHOLDER } = require('./config')

App({
  globalData: {
    /**
     * 画作列表是否需要刷新。
     * 上传页保存成功 / 详情页删除成功后置为 true，
     * 首页 onShow 时发现为 true 就重新拉取，避免整页 reload。
     */
    listDirty: false
  },

  onLaunch() {
    // 基础库低于 2.2.3 没有 wx.cloud，直接提示，避免后续一堆 undefined 报错
    if (!wx.cloud) {
      console.error('[app] 当前微信基础库版本过低，无法使用云开发。请升级开发者工具或基础库到 2.2.3+')
      return
    }

    // 占位符未替换时，不传 env，使用工具里当前选中的默认环境
    const initOptions = { traceUser: true }
    if (!IS_PLACEHOLDER) {
      initOptions.env = ENV_ID
    } else {
      console.warn('[app] config.js 里的云环境 ID 还是占位符，已退化为使用默认环境。建议尽快填写，避免多环境时连错。')
    }

    wx.cloud.init(initOptions)
  }
})
