import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = BridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

class BridgeViewController: CAPBridgeViewController {
    // Behind the page, use the game's own paper color, light or dark: it shows until the page is drawn, and iOS
    // blends it into the status bar. backgroundColor in capacitor.config.json can only be the light one.
    override func capacitorDidLoad() {
        let paper = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 18 / 255, green: 24 / 255, blue: 28 / 255, alpha: 1)
                : UIColor(red: 251 / 255, green: 248 / 255, blue: 241 / 255, alpha: 1)
        }
        webView?.backgroundColor = paper
        webView?.scrollView.backgroundColor = paper
    }
}
