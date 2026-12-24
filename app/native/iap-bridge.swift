// app/native/iap-bridge.swift — Apple StoreKit 2 subscription + boost IAP bridge (BEL-499 / BEL-524).
// Supports both International (USD) and China (CNY) App Store builds (iOS + MAS macOS).
// Ironclad invariant: NEVER call tx.finish() until JS confirms bt-iap-verify HTTP 200.

import Foundation
import StoreKit
import WebKit
#if canImport(UIKit)
import UIKit
#endif
#if canImport(AppKit)
import AppKit
#endif

@available(iOS 15.0, macOS 12.0, *)
final class MTIapBridge: NSObject, WKScriptMessageHandler {
    static let shared = MTIapBridge()
    private static let manageSubscriptionsUrl = URL(string: "https://apps.apple.com/account/subscriptions")!

    // Canonical dual-flavor StoreKit 2 product IDs (BEL-524 §8.10.4):
    //   Intl:  com.belliedmonkeytranslator.pro.monthly, com.belliedmonkeytranslator.pro.yearly,
    //          com.belliedmonkeytranslator.credit.499
    //   China: com.belliedmonkeytranslator.cn.pro.monthly, com.belliedmonkeytranslator.cn.pro.yearly,
    //          com.belliedmonkeytranslator.cn.credit.30
    static let defaultProductIds: [String] = [
        "com.belliedmonkeytranslator.pro.yearly",
        "com.belliedmonkeytranslator.pro.monthly",
        "com.belliedmonkeytranslator.credit.499",
        "com.belliedmonkeytranslator.cn.pro.yearly",
        "com.belliedmonkeytranslator.cn.pro.monthly",
        "com.belliedmonkeytranslator.cn.credit.30",
    ]

    private weak var webView: WKWebView?
    private var updatesTask: Task<Void, Never>?
    private var cachedProducts: [String: Product] = [:]
    private var pendingTransactions: [String: StoreKit.Transaction] = [:]
    private var attached = false

    static func isSupportedChannel() -> Bool {
        #if os(macOS)
        if (Bundle.main.object(forInfoDictionaryKey: "MTDistributionChannel") as? String) == "direct" {
            return false
        }
        #endif
        return true
    }

    static func attach(_ view: WKWebView) {
        guard isSupportedChannel() else { return }
        shared.webView = view
        if !shared.attached {
            shared.attached = true
            view.configuration.userContentController.add(shared, name: "mtIap")
            shared.startTransactionUpdatesListener()
        }
    }

    private func startTransactionUpdatesListener() {
        updatesTask?.cancel()
        updatesTask = Task.detached(priority: .background) { [weak self] in
            for await result in StoreKit.Transaction.updates {
                guard let self = self else { return }
                await self.handleVerificationResult(result, fromUpdate: true, isRestore: false)
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "mtIap", let body = message.body as? [String: Any] else { return }
        let action = (body["action"] as? String) ?? ""
        switch action {
        case "products":
            let ids = (body["ids"] as? [String]) ?? []
            Task { await self.loadProducts(ids: ids) }
        case "purchase":
            let productId = (body["productId"] as? String) ?? ""
            let accountToken = (body["appAccountToken"] as? String) ?? ""
            Task { await self.purchase(productId: productId, appAccountToken: accountToken) }
        case "finish":
            let txId = (body["transactionId"] as? String) ?? ""
            Task { await self.finishTransaction(transactionId: txId) }
        case "sync_unfinished":
            Task { await self.syncUnfinished() }
        case "iap-restore", "restore":
            Task { await self.restoreSubscriptions() }
        case "iap-manage-subscriptions", "manage", "manage_subscriptions":
            Task { await self.manageSubscriptions() }
        default:
            break
        }
    }

    private func productTypeString(_ t: Product.ProductType) -> String {
        switch t {
        case .autoRenewable: return "autoRenewable"
        case .consumable: return "consumable"
        case .nonConsumable: return "nonConsumable"
        case .nonRenewable: return "nonRenewable"
        default: return "unknown"
        }
    }

    private func periodUnitString(_ u: Product.SubscriptionPeriod.Unit) -> String {
        switch u {
        case .day: return "day"
        case .week: return "week"
        case .month: return "month"
        case .year: return "year"
        @unknown default: return "unknown"
        }
    }

    private func loadProducts(ids: [String]) async {
        guard !ids.isEmpty else {
            deliver(["type": "products", "products": []])
            return
        }
        do {
            let list = try await Product.products(for: Set(ids))
            var out: [[String: Any]] = []
            for p in list {
                cachedProducts[p.id] = p
                var row: [String: Any] = [
                    "id": p.id,
                    "displayPrice": p.displayPrice,
                    "displayName": p.displayName,
                    "description": p.description,
                    "productType": productTypeString(p.type),
                ]
                if let sub = p.subscription {
                    row["subscription"] = [
                        "subscriptionGroupID": sub.subscriptionGroupID,
                        "periodUnit": periodUnitString(sub.subscriptionPeriod.unit),
                        "periodValue": sub.subscriptionPeriod.value,
                    ]
                }
                out.append(row)
            }
            deliver(["type": "products", "products": out])
        } catch {
            deliver(["type": "products_error", "message": error.localizedDescription])
        }
    }

    private func purchase(productId: String, appAccountToken: String) async {
        guard !productId.isEmpty else {
            deliver(["type": "error", "code": "missing_product", "productId": productId])
            return
        }
        do {
            let product: Product
            if let cached = cachedProducts[productId] {
                product = cached
            } else {
                let fetched = try await Product.products(for: [productId])
                guard let first = fetched.first else {
                    deliver(["type": "error", "code": "product_not_found", "productId": productId])
                    return
                }
                cachedProducts[first.id] = first
                product = first
            }

            var options: Set<Product.PurchaseOption> = []
            if let uuid = UUID(uuidString: appAccountToken) {
                options.insert(.appAccountToken(uuid))
            }

            let result = try await product.purchase(options: options)
            switch result {
            case .success(let verification):
                await handleVerificationResult(verification, fromUpdate: false, isRestore: false)
            case .userCancelled:
                deliver(["type": "cancelled", "productId": productId])
            case .pending:
                deliver(["type": "pending", "productId": productId])
            @unknown default:
                deliver(["type": "error", "code": "unknown_purchase_result", "productId": productId])
            }
        } catch {
            deliver(["type": "error", "code": "purchase_failed", "productId": productId, "message": error.localizedDescription])
        }
    }

    private func handleVerificationResult(_ verification: VerificationResult<StoreKit.Transaction>, fromUpdate: Bool, isRestore: Bool) async {
        switch verification {
        case .verified(let tx):
            let txId = String(tx.id)
            pendingTransactions[txId] = tx
            var payload: [String: Any] = [
                "type": "purchased",
                "productId": tx.productID,
                "transactionId": txId,
                "originalTransactionId": String(tx.originalID),
                "jws": verification.jwsRepresentation,
                "unfinished": fromUpdate,
                "isRestore": isRestore,
                "productType": productTypeString(tx.productType),
            ]
            if let exp = tx.expirationDate {
                payload["expirationDateMs"] = Int64(exp.timeIntervalSince1970 * 1000)
            }
            deliver(payload)
        case .unverified(_, let err):
            deliver([
                "type": "error",
                "code": "unverified",
                "isRestore": isRestore,
                "message": err.localizedDescription,
            ])
        }
    }

    private func finishTransaction(transactionId: String) async {
        guard !transactionId.isEmpty else { return }
        if let tx = pendingTransactions.removeValue(forKey: transactionId) {
            await tx.finish()
            deliver(["type": "finished", "transactionId": transactionId])
            return
        }
        for await result in StoreKit.Transaction.unfinished {
            if case .verified(let tx) = result, String(tx.id) == transactionId {
                await tx.finish()
                deliver(["type": "finished", "transactionId": transactionId])
                return
            }
        }
    }

    private func syncUnfinished() async {
        for await result in StoreKit.Transaction.unfinished {
            await handleVerificationResult(result, fromUpdate: true, isRestore: false)
        }
    }

    private func restoreSubscriptions() async {
        do {
            try await AppStore.sync()
            var seen = Set<String>()
            var count = 0
            for await result in StoreKit.Transaction.currentEntitlements {
                if case .verified(let tx) = result {
                    let txId = String(tx.id)
                    if seen.insert(txId).inserted {
                        count += 1
                        await handleVerificationResult(result, fromUpdate: true, isRestore: true)
                    }
                }
            }
            for await result in StoreKit.Transaction.unfinished {
                if case .verified(let tx) = result {
                    let txId = String(tx.id)
                    if seen.insert(txId).inserted {
                        count += 1
                        await handleVerificationResult(result, fromUpdate: true, isRestore: true)
                    }
                }
            }
            deliver(["type": "restore_complete", "count": count])
        } catch {
            deliver([
                "type": "restore_error",
                "code": "restore_failed",
                "message": error.localizedDescription,
            ])
        }
    }

    private func manageSubscriptions() async {
        #if os(iOS)
        let scene: UIWindowScene? = await MainActor.run {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
        }
        if let activeScene = scene {
            do {
                try await AppStore.showManageSubscriptions(in: activeScene)
                deliver(["type": "manage_complete", "ok": true])
                return
            } catch {
                // Fall back to Apple manage subscriptions URL below.
            }
        }
        await MainActor.run {
            UIApplication.shared.open(Self.manageSubscriptionsUrl, options: [:], completionHandler: nil)
        }
        deliver(["type": "manage_complete", "ok": true, "fallbackUrl": Self.manageSubscriptionsUrl.absoluteString])
        #elseif os(macOS)
        let opened: Bool = await MainActor.run {
            NSWorkspace.shared.open(Self.manageSubscriptionsUrl)
        }
        deliver(["type": "manage_complete", "ok": opened, "fallbackUrl": Self.manageSubscriptionsUrl.absoluteString])
        #else
        deliver(["type": "manage_complete", "ok": false, "code": "unsupported_platform"])
        #endif
    }

    private func deliver(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "if (typeof window.__mtIapEvent === 'function') { window.__mtIapEvent(\(json)); }"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }
}
