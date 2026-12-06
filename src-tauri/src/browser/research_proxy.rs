use std::{io, net::SocketAddr, sync::Arc, time::Duration};
use tauri::Url;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream, lookup_host},
    sync::{OnceCell, Semaphore},
    time::timeout,
};

use super::public_url;

// A fresh browser profile isolates data, not the network. Give Chromium only a
// CONNECT proxy that resolves once and dials the checked address itself.
pub async fn port() -> Result<u16, String> {
    static PORT: OnceCell<u16> = OnceCell::const_new();
    PORT.get_or_try_init(|| async {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let capacity = Arc::new(Semaphore::new(64));
        tauri::async_runtime::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let Ok(permit) = capacity.clone().try_acquire_owned() else {
                    continue;
                };
                tauri::async_runtime::spawn(async move {
                    let _permit = permit;
                    let _ = serve(client).await;
                });
            }
        });
        Ok::<_, io::Error>(port)
    })
    .await
    .copied()
    .map_err(|error| format!("Could not start the research browser network: {error}"))
}

fn connect_target(line: &str) -> Option<Url> {
    let authority = line
        .strip_prefix("CONNECT ")?
        .strip_suffix(" HTTP/1.1\r\n")?;
    if !authority.ends_with(":443") || authority.contains(['/', '\\', '?', '#', '%', '@']) {
        return None;
    }
    // aislop-ignore-next-line ai-slop/hardcoded-url -- Add a scheme to parse a CONNECT authority, not a deployment address.
    Url::parse(&format!("https://{authority}"))
        .ok()
        .filter(public_url)
        .filter(|url| url.port_or_known_default() == Some(443))
}

fn public_address(address: SocketAddr) -> bool {
    if let std::net::IpAddr::V6(ip) = address.ip()
        && ip.segments()[0] == 0x2001
        && ip.segments()[1] < 0x200
    {
        return false;
    }
    super::public_ip(address.ip())
}

async fn dial(client: &mut BufReader<TcpStream>) -> Option<TcpStream> {
    let mut line = Vec::new();
    // Limit both the request line and the aggregate header size before allocating.
    let mut headers = tokio::io::AsyncReadExt::take(client, 8192);
    headers.read_until(b'\n', &mut line).await.ok()?;
    let url = connect_target(std::str::from_utf8(&line).ok()?)?;
    loop {
        line.clear();
        if headers.read_until(b'\n', &mut line).await.ok()? == 0 {
            return None;
        }
        if line == b"\r\n" {
            break;
        }
    }
    let host = url.host_str()?.trim_matches(['[', ']']);
    let addresses: Vec<_> = lookup_host((host, 443)).await.ok()?.collect();
    if addresses.is_empty() || addresses.iter().any(|address| !public_address(*address)) {
        return None;
    }
    TcpStream::connect(addresses.as_slice()).await.ok()
}

async fn serve(client: TcpStream) -> io::Result<()> {
    let mut client = BufReader::new(client);
    let Ok(Some(mut upstream)) = timeout(Duration::from_secs(8), dial(&mut client)).await else {
        return client
            .write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
            .await;
    };
    client
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await?;
    let _ = timeout(
        Duration::from_secs(120),
        tokio::io::copy_bidirectional(&mut client, &mut upstream),
    )
    .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{connect_target, public_address};

    #[test]
    fn research_proxy_only_tunnels_to_public_tls_destinations() {
        assert!(connect_target("CONNECT example.com:443 HTTP/1.1\r\n").is_some());
        for target in [
            "example.com:444",
            "127.0.0.1:443",
            "router.internal:443",
            "[::1]:443",
        ] {
            assert!(connect_target(&format!("CONNECT {target} HTTP/1.1\r\n")).is_none());
        }
        // A public-looking hostname can still resolve to a private or transition address.
        for address in [
            "10.0.0.1:443",
            "169.254.169.254:443",
            "[::ffff:127.0.0.1]:443",
            "[2001::1]:443",
        ] {
            assert!(!public_address(address.parse().unwrap()), "{address}");
        }
    }
}
