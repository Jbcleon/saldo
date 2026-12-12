import { ImageResponse } from 'next/og'

export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

export default function AppleIcon() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#15392b',
        color: '#f6f7f3',
        fontSize: 120,
        letterSpacing: -6,
      }}
    >
      s<span style={{ color: '#b9e7c5' }}>.</span>
    </div>,
    size,
  )
}
