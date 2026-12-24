/**
 * 上传页：批量从相册选图 + 逐张填写作品名，一次保存到云端
 *
 * 交互：
 *   1. wx.chooseMedia 一次最多选 BATCH_MAX 张，可分批「继续添加」
 *   2. 每张默认给「作品 1 / 作品 2 …」，可逐张改名、可单独删除
 *   3. 提交后按顺序逐张上传：先传云存储拿 fileID，再写云数据库
 *   4. 单张失败时回删该张已上传的文件，其余继续；失败项保留在列表里可一键重试
 */
const { TITLE_MAX, BATCH_MAX } = require('../../config')
const { uploadImage, addArt } = require('../../utils/cloud')

const app = getApp()

/** 生成列表项唯一 key（批量添加时避免 wx:key 冲突） */
function makeKey(i) {
  return `a_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`
}

/** 根据数量生成按钮文案 */
function submitTextOf(n) {
  return n > 1 ? `保存到云端（${n} 幅）` : '保存到云端'
}

Page({
  data: {
    items: [],           // [{ key, localPath, title, width, height }]
    maxLen: TITLE_MAX,
    batchMax: BATCH_MAX,
    submitText: '保存到云端',
    submitting: false    // 提交中，锁住按钮防重复提交
  },

  /** 从手机相册选图（可多选，compressed 由微信自动压缩） */
  chooseImage() {
    if (this.data.submitting) return

    const remain = BATCH_MAX - this.data.items.length
    if (remain <= 0) {
      wx.showToast({ title: `一次最多选 ${BATCH_MAX} 张`, icon: 'none' })
      return
    }

    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album'],   // 想同时支持拍照，改成 ['album', 'camera']
      success: (res) => {
        const files = res.tempFiles || []
        if (!files.length) return

        const start = this.data.items.length
        const added = files.map((file, i) => ({
          key: makeKey(i),
          localPath: file.tempFilePath,
          title: `作品 ${start + i + 1}`,
          width: file.width || 0,
          height: file.height || 0
        }))

        const items = this.data.items.concat(added)
        this.setData({ items, submitText: submitTextOf(items.length) })

        // 补齐缺失的原图尺寸（部分老版本基础库不返回 width/height）
        added.forEach((item, idx) => {
          if (item.width && item.height) return
          wx.getImageInfo({
            src: item.localPath,
            success: (info) => {
              this.setData({
                [`items[${start + idx}].width`]: info.width,
                [`items[${start + idx}].height`]: info.height
              })
            },
            fail: () => {}
          })
        })
      },
      fail: (err) => {
        // 用户主动取消不算错误，不弹提示
        if (err && err.errMsg && err.errMsg.indexOf('cancel') > -1) return
        console.error('[upload] 选择图片失败', err)
        wx.showToast({ title: '选择图片失败', icon: 'none' })
      }
    })
  },

  /** 修改某一张的作品名 */
  onTitleInput(e) {
    const { index } = e.currentTarget.dataset
    this.setData({ [`items[${index}].title`]: e.detail.value })
  },

  /** 移除某一张 */
  removeItem(e) {
    if (this.data.submitting) return
    const { index } = e.currentTarget.dataset
    const items = this.data.items.slice()
    items.splice(Number(index), 1)
    this.setData({ items, submitText: submitTextOf(items.length) })
  },

  /** 批量提交 */
  async onSubmit() {
    if (this.data.submitting) return

    const items = this.data.items
    if (!items.length) {
      wx.showToast({ title: '请先选择画作图片', icon: 'none' })
      return
    }

    // 提交前先统一校验名称，避免传了一半才发现某张没起名
    for (let i = 0; i < items.length; i++) {
      if (!(items[i].title || '').trim()) {
        wx.showToast({ title: `请填写第 ${i + 1} 幅的作品名称`, icon: 'none' })
        return
      }
    }

    this.setData({ submitting: true })
    const total = items.length
    const failed = []
    let succeeded = 0

    // 逐张串行上传，避免并发过多被限流；loading 标题实时显示进度
    for (let i = 0; i < total; i++) {
      const item = items[i]
      wx.showLoading({ title: `上传 ${i + 1}/${total}`, mask: true })

      let fileID = ''
      try {
        // 1. 图片 → 云存储
        fileID = await uploadImage(item.localPath)

        // 2. 记录 → 云数据库
        await addArt({
          title: item.title.trim(),
          fileID,
          width: item.width,
          height: item.height
        })
        succeeded++
      } catch (err) {
        console.error(`[upload] 第 ${i + 1} 张（${item.title}）保存失败`, err)

        // 3. 单张回滚：图片已传成功但记录没写进去，删掉该张图片
        if (fileID) {
          try {
            await wx.cloud.deleteFile({ fileList: [fileID] })
          } catch (e) {
            console.warn('[upload] 回滚删除图片失败', e)
          }
        }
        failed.push(item)
      }
    }

    wx.hideLoading()

    if (succeeded > 0) {
      app.globalData.listDirty = true
    }

    if (!failed.length) {
      // 全部成功：清空列表并返回首页
      this.setData({ items: [], submitText: '保存到云端', submitting: false })
      wx.showToast({ title: `已保存 ${succeeded} 幅`, icon: 'success', duration: 1200 })
      setTimeout(() => wx.navigateBack(), 1200)
    } else {
      // 部分失败：清掉已成功的，只留失败项供直接重试
      const titles = failed.map((x) => x.title.trim())
      this.setData({ items: failed, submitText: submitTextOf(failed.length), submitting: false })
      wx.showModal({
        title: '部分保存失败',
        content: `成功 ${succeeded} 幅，失败 ${failed.length} 幅（${titles.join('、')}）。失败的作品已保留，可再点一次保存重试。`,
        showCancel: false,
        confirmText: '知道了'
      })
    }
  }
})
