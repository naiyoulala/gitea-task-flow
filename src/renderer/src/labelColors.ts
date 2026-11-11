export function labelColor(value?: string): string {
  return value && /^#?[a-f\d]{6}$/i.test(value) ? `#${value.replace(/^#/, '').toLowerCase()}` : '#909399'
}

export function labelStyle(value?: string): Record<string, string> {
  const background = labelColor(value)
  const channels = [1, 3, 5].map(offset => {
    const channel = parseInt(background.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  const foreground = luminance > 0.179 ? '#000000' : '#ffffff'
  return { backgroundColor: background, color: foreground, borderColor: background, '--el-tag-bg-color': background, '--el-tag-text-color': foreground, '--el-tag-border-color': background }
}
