// Draws the app icon: the Mac icon's two discs and lens, edge to edge. Run: swift icon.swift
import AppKit
let c = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
func fill(_ r: Double, _ g: Double, _ b: Double) { c.setFillColor(CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: 1)) }
fill(0x23, 0x21, 0x1e); c.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
c.setBlendMode(.screen); let k = 1024.0 / 824; let r = 190 * k
fill(0xdd, 0x85, 0x60); c.fillEllipse(in: CGRect(x: 512 - 102 * k - r, y: 512 - r, width: 2 * r, height: 2 * r))
fill(0x3f, 0xb5, 0x96); c.fillEllipse(in: CGRect(x: 512 + 102 * k - r, y: 512 - r, width: 2 * r, height: 2 * r))
try NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "Duo/Assets.xcassets/AppIcon.appiconset/icon.png"))
