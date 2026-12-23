import ExpoModulesCore
import Foundation

private enum DlnaSoapError: LocalizedError {
  case deviceNotFound(String)
  case invalidArguments(String)
  case unsupportedService(String)
  case soapFailed(String)
  case rejected(String, String)

  var errorDescription: String? {
    switch self {
    case .deviceNotFound(let id):
      return "DLNA device not found: \(id)"
    case .invalidArguments(let msg):
      return msg
    case .unsupportedService(let msg):
      return msg
    case .soapFailed(let msg):
      return msg
    case .rejected(let action, let detail):
      return "DLNA \(action) failed: \(detail)"
    }
  }
}

public final class DlnaCastModule: Module {
  private var discovery: DlnaDiscovery?
  private var destroyed = false
  private let soapQueue = DispatchQueue(label: "com.lumajelly.dlna.soap", qos: .userInitiated, attributes: .concurrent)

  private var isSupportedPlatform: Bool {
    #if os(tvOS)
    return false
    #else
    return true
    #endif
  }

  private func ensureDiscovery() -> DlnaDiscovery {
    if let existing = discovery {
      return existing
    }
    let created = DlnaDiscovery { [weak self] devices in
      guard let self, !self.destroyed else { return }
      self.sendEvent("onDevicesChanged", [
        "devices": devices.map { $0.toDictionary() }
      ])
    }
    discovery = created
    return created
  }

  private func requireDevice(_ deviceId: String) throws -> DlnaDeviceRecord {
    guard let device = ensureDiscovery().findDevice(id: deviceId) else {
      throw DlnaSoapError.deviceNotFound(deviceId)
    }
    return device
  }

  private func queryTransportState(device: DlnaDeviceRecord) -> String {
    let transportXml = try? invokeSoapSync(
      controlUrl: device.avTransportUrl,
      serviceType: device.avTransportServiceType,
      action: "GetTransportInfo",
      bodyXml: "<InstanceID>0</InstanceID>"
    )
    return transportXml
      .flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "CurrentTransportState") }?
      .uppercased() ?? "UNKNOWN"
  }

  private func queryPositionInfo(device: DlnaDeviceRecord) -> (positionSec: Double, durationSec: Double) {
    let positionXml = try? invokeSoapSync(
      controlUrl: device.avTransportUrl,
      serviceType: device.avTransportServiceType,
      action: "GetPositionInfo",
      bodyXml: "<InstanceID>0</InstanceID>"
    )
    let positionSec = positionXml
      .flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "RelTime") }
      .map { DlnaProtocol.parseTimeToSeconds($0) } ?? 0
    let durationSec = positionXml
      .flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "TrackDuration") }
      .map { DlnaProtocol.parseTimeToSeconds($0) } ?? 0
    return (positionSec, durationSec)
  }

  private func invokeSeek(device: DlnaDeviceRecord, positionSec: Double) throws {
    let target = DlnaProtocol.formatDuration(positionSec)
    do {
      _ = try invokeSoapSync(
        controlUrl: device.avTransportUrl,
        serviceType: device.avTransportServiceType,
        action: "Seek",
        bodyXml: "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>\(target)</Target>"
      )
    } catch let relError as DlnaSoapError {
      if case .rejected = relError {
        // Some DLNA renderers only implement ABS_TIME instead of REL_TIME.
        do {
          _ = try invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "Seek",
            bodyXml: "<InstanceID>0</InstanceID><Unit>ABS_TIME</Unit><Target>\(target)</Target>"
          )
          return
        } catch {
          throw relError
        }
      }
      throw relError
    }
  }

  private func seekToStartPosition(device: DlnaDeviceRecord, startPositionSec: Double) {
    let tolerance = min(15.0, max(2.0, startPositionSec * 0.25))
    let hasLanded: (Double) -> Bool = { pos in
      pos > 0.0 && pos >= max(0.0, startPositionSec - tolerance)
    }

    // Wait for the renderer to leave TRANSITIONING / initialize the decoder
    // before issuing Seek; many TVs/projectors silently drop Seek sent too early.
    var sawPlaying = false
    var currentPos = 0.0
    for _ in 0..<8 {
      Thread.sleep(forTimeInterval: 0.35)
      let state = queryTransportState(device: device)
      let info = queryPositionInfo(device: device)
      currentPos = info.positionSec
      if state == "PLAYING" { sawPlaying = true }
      if hasLanded(info.positionSec) { return }
      if sawPlaying && (state == "STOPPED" || state == "NO_MEDIA_PRESENT") { return }
      if state == "PLAYING" || info.positionSec > 0.0 || info.durationSec > 0.0 { break }
    }

    if hasLanded(currentPos) { return }

    for attempt in 0..<3 {
      let seekOk = (try? invokeSeek(device: device, positionSec: startPositionSec)) != nil
      Thread.sleep(forTimeInterval: 0.5)
      let state = queryTransportState(device: device)
      let info = queryPositionInfo(device: device)
      if hasLanded(info.positionSec) { return }
      if state == "PLAYING" { sawPlaying = true }
      if sawPlaying && (state == "STOPPED" || state == "NO_MEDIA_PRESENT") { return }
      // Avoid looping on renderers whose GetPositionInfo always returns 0/NOT_IMPLEMENTED.
      if seekOk && info.positionSec <= 0.0 && state == "PLAYING" && attempt >= 1 { return }
      if attempt < 2 {
        Thread.sleep(forTimeInterval: 0.65)
      }
    }
  }

  private func invokeSoapSync(
    controlUrl: String,
    serviceType: String,
    action: String,
    bodyXml: String
  ) throws -> String {
    guard let url = URL(string: controlUrl) else {
      throw DlnaSoapError.invalidArguments("Invalid DLNA control URL: \(controlUrl)")
    }
    let envelope = DlnaProtocol.buildSoapEnvelope(serviceType: serviceType, action: action, bodyXml: bodyXml)
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10.0)
    request.httpMethod = "POST"
    request.setValue("text/xml; charset=\"utf-8\"", forHTTPHeaderField: "Content-Type")
    request.setValue("\"\(serviceType)#\(action)\"", forHTTPHeaderField: "SOAPAction")
    request.httpBody = envelope.data(using: .utf8)

    let semaphore = DispatchSemaphore(value: 0)
    var resultData: Data?
    var resultResponse: URLResponse?
    var resultError: Error?

    let task = URLSession.shared.dataTask(with: request) { data, response, error in
      resultData = data
      resultResponse = response
      resultError = error
      semaphore.signal()
    }
    task.resume()
    if semaphore.wait(timeout: .now() + 11.0) == .timedOut {
      task.cancel()
      throw DlnaSoapError.soapFailed("DLNA \(action) timed out")
    }
    if let resultError {
      throw DlnaSoapError.soapFailed("DLNA \(action) failed: \(resultError.localizedDescription)")
    }
    let text = resultData.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    if let http = resultResponse as? HTTPURLResponse,
       !(200..<300).contains(http.statusCode) || DlnaProtocol.extractXmlTagValue(xml: text, tagName: "Fault") != nil {
      let detail = DlnaProtocol.extractXmlTagValue(xml: text, tagName: "errorDescription")
        ?? DlnaProtocol.extractXmlTagValue(xml: text, tagName: "faultstring")
        ?? "HTTP \(http.statusCode)"
      throw DlnaSoapError.rejected(action, detail)
    }
    return text
  }

  public func definition() -> ModuleDefinition {
    Name("LumaDlnaCast")

    Events("onDevicesChanged")

    OnDestroy {
      self.destroyed = true
      self.discovery?.stop()
      self.discovery = nil
    }

    Function("isAvailable") { () -> Bool in
      return self.isSupportedPlatform
    }

    Function("getDevices") { () -> [[String: Any]] in
      guard self.isSupportedPlatform else { return [] }
      return self.ensureDiscovery().getDevices().map { $0.toDictionary() }
    }

    AsyncFunction("startDiscovery") {
      guard self.isSupportedPlatform else { return }
      self.ensureDiscovery().start()
    }

    AsyncFunction("stopDiscovery") {
      self.discovery?.stop()
    }

    AsyncFunction("loadMedia") { (options: [String: Any], promise: Promise) in
      self.soapQueue.async {
        do {
          let deviceId = (options["deviceId"] as? String) ?? ""
          let url = (options["url"] as? String) ?? ""
          let title = (options["title"] as? String) ?? ""
          let rawMime = (options["mimeType"] as? String) ?? ""
          let mimeType = rawMime.isEmpty ? "video/mp4" : rawMime
          let durationSec = (options["durationSec"] as? NSNumber)?.doubleValue
          let startPositionSec = (options["startPositionSec"] as? NSNumber)?.doubleValue ?? 0

          if deviceId.isEmpty || url.isEmpty {
            throw DlnaSoapError.invalidArguments("Missing DLNA deviceId or media url")
          }
          let device = try self.requireDevice(deviceId)
          let stopped = (try? self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "Stop",
            bodyXml: "<InstanceID>0</InstanceID>"
          )) != nil
          if stopped {
            Thread.sleep(forTimeInterval: 0.2)
          }
          let didl = options["omitMetadata"] as? Bool == true
            ? ""
            : DlnaProtocol.buildDidlLite(
              mediaUrl: url,
              title: title,
              mimeType: mimeType,
              durationSec: durationSec
            )
          let setUriBody = "<InstanceID>0</InstanceID>"
            + "<CurrentURI>\(DlnaProtocol.escapeXml(url))</CurrentURI>"
            + "<CurrentURIMetaData>\(DlnaProtocol.escapeXml(didl))</CurrentURIMetaData>"
          _ = try self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "SetAVTransportURI",
            bodyXml: setUriBody
          )
          Thread.sleep(forTimeInterval: 0.15)
          do {
            _ = try self.invokeSoapSync(
              controlUrl: device.avTransportUrl,
              serviceType: device.avTransportServiceType,
              action: "Play",
              bodyXml: "<InstanceID>0</InstanceID><Speed>1</Speed>"
            )
          } catch DlnaSoapError.rejected(let action, _) where action == "Play" {
            if self.queryTransportState(device: device) != "PLAYING" {
              Thread.sleep(forTimeInterval: 0.4)
              do {
                _ = try self.invokeSoapSync(
                  controlUrl: device.avTransportUrl,
                  serviceType: device.avTransportServiceType,
                  action: "Play",
                  bodyXml: "<InstanceID>0</InstanceID><Speed>1</Speed>"
                )
              } catch {
                if self.queryTransportState(device: device) != "PLAYING" {
                  throw error
                }
              }
            }
          }
          if startPositionSec > 2.0 {
            self.seekToStartPosition(device: device, startPositionSec: startPositionSec)
          }
          promise.resolve(nil)
        } catch DlnaSoapError.rejected(let action, let detail) {
          let code: String
          switch action {
          case "SetAVTransportURI":
            code = "ERR_DLNA_SET_URI"
          case "Play":
            code = "ERR_DLNA_PLAY"
          default:
            code = "ERR_DLNA_SOAP"
          }
          promise.reject(code, "DLNA \(action) failed: \(detail)")
        } catch {
          promise.reject("ERR_DLNA_LOAD", error.localizedDescription)
        }
      }
    }

    AsyncFunction("play") { (deviceId: String, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          _ = try self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "Play",
            bodyXml: "<InstanceID>0</InstanceID><Speed>1</Speed>"
          )
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_PLAY", error.localizedDescription)
        }
      }
    }

    AsyncFunction("pause") { (deviceId: String, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          _ = try self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "Pause",
            bodyXml: "<InstanceID>0</InstanceID>"
          )
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_PAUSE", error.localizedDescription)
        }
      }
    }

    AsyncFunction("stop") { (deviceId: String, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          _ = try self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "Stop",
            bodyXml: "<InstanceID>0</InstanceID>"
          )
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_STOP", error.localizedDescription)
        }
      }
    }

    AsyncFunction("seek") { (deviceId: String, positionSec: Double, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          try self.invokeSeek(device: device, positionSec: positionSec)
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_SEEK", error.localizedDescription)
        }
      }
    }

    AsyncFunction("getPlaybackStatus") { (deviceId: String, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          let transportXml = try? self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "GetTransportInfo",
            bodyXml: "<InstanceID>0</InstanceID>"
          )
          let positionXml = try? self.invokeSoapSync(
            controlUrl: device.avTransportUrl,
            serviceType: device.avTransportServiceType,
            action: "GetPositionInfo",
            bodyXml: "<InstanceID>0</InstanceID>"
          )
          let rawState = transportXml.flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "CurrentTransportState") }?.uppercased()
          let knownStates: Set<String> = ["PLAYING", "PAUSED_PLAYBACK", "STOPPED", "TRANSITIONING", "NO_MEDIA_PRESENT"]
          let transportState = (rawState != nil && knownStates.contains(rawState!)) ? rawState! : "UNKNOWN"
          let positionSec = positionXml
            .flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "RelTime") }
            .map { DlnaProtocol.parseTimeToSeconds($0) } ?? 0
          let durationSec = positionXml
            .flatMap { DlnaProtocol.extractXmlTagValue(xml: $0, tagName: "TrackDuration") }
            .map { DlnaProtocol.parseTimeToSeconds($0) } ?? 0

          var result: [String: Any] = [
            "transportState": transportState,
            "positionSec": positionSec,
            "durationSec": durationSec,
          ]
          if let rcUrl = device.renderingControlUrl {
            if let volXml = try? self.invokeSoapSync(
              controlUrl: rcUrl,
              serviceType: device.renderingControlServiceType,
              action: "GetVolume",
              bodyXml: "<InstanceID>0</InstanceID><Channel>Master</Channel>"
            ),
              let volStr = DlnaProtocol.extractXmlTagValue(xml: volXml, tagName: "CurrentVolume"),
              let vol = Int(volStr)
            {
              result["volume"] = vol
            } else {
              result["volume"] = NSNull()
            }
            if let muteXml = try? self.invokeSoapSync(
              controlUrl: rcUrl,
              serviceType: device.renderingControlServiceType,
              action: "GetMute",
              bodyXml: "<InstanceID>0</InstanceID><Channel>Master</Channel>"
            ),
              let muteStr = DlnaProtocol.extractXmlTagValue(xml: muteXml, tagName: "CurrentMute")
            {
              result["muted"] = (muteStr == "1" || muteStr.caseInsensitiveCompare("true") == .orderedSame)
            } else {
              result["muted"] = NSNull()
            }
          } else {
            result["volume"] = NSNull()
            result["muted"] = NSNull()
          }
          promise.resolve(result)
        } catch {
          promise.reject("ERR_DLNA_STATUS", error.localizedDescription)
        }
      }
    }

    AsyncFunction("setVolume") { (deviceId: String, volume: Int, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          guard let rcUrl = device.renderingControlUrl else {
            throw DlnaSoapError.unsupportedService("Device does not support RenderingControl")
          }
          let clamped = max(0, min(100, volume))
          _ = try self.invokeSoapSync(
            controlUrl: rcUrl,
            serviceType: device.renderingControlServiceType,
            action: "SetVolume",
            bodyXml: "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>\(clamped)</DesiredVolume>"
          )
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_VOLUME", error.localizedDescription)
        }
      }
    }

    AsyncFunction("setMute") { (deviceId: String, muted: Bool, promise: Promise) in
      self.soapQueue.async {
        do {
          let device = try self.requireDevice(deviceId)
          guard let rcUrl = device.renderingControlUrl else {
            throw DlnaSoapError.unsupportedService("Device does not support RenderingControl")
          }
          let muteVal = muted ? "1" : "0"
          _ = try self.invokeSoapSync(
            controlUrl: rcUrl,
            serviceType: device.renderingControlServiceType,
            action: "SetMute",
            bodyXml: "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>\(muteVal)</DesiredMute>"
          )
          promise.resolve(nil)
        } catch {
          promise.reject("ERR_DLNA_MUTE", error.localizedDescription)
        }
      }
    }
  }
}
