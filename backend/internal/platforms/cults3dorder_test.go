package platforms

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-rod/rod"
	"github.com/go-rod/rod/lib/launcher"

	"meshdepot/internal/browser"
)

const cults3dTestModel = "https://cults3d.com/en/3d-model/art/paid-dragon"

// orderFlowOn runs the order flow in a real browser that gets every page from
// the given function, and returns the path it ended on.
func orderFlowOn(t *testing.T, pageAt func(path string) string) (endedOn string, failure error) {
	t.Helper()
	chromium, found := launcher.LookPath()
	if !found {
		t.Skip("no Chromium on this machine")
	}
	browserFailure := browser.New(chromium).WithPage(90*time.Second, func(page *rod.Page) error {
		router := page.HijackRequests()
		router.MustAdd("*", func(hijack *rod.Hijack) {
			hijack.Response.SetHeader("Content-Type", "text/html")
			hijack.Response.Payload().ResponseCode = http.StatusOK
			hijack.Response.SetBody(pageAt(hijack.Request.URL().Path))
		})
		go router.Run()
		defer func() { _ = router.Stop() }()
		failure = cults3dOrderFlow(page, cults3dTestModel)
		if info, infoFailure := page.Info(); infoFailure == nil {
			endedOn = strings.TrimPrefix(info.URL, "https://cults3d.com")
		}
		return nil
	})
	if browserFailure != nil {
		t.Fatal(browserFailure)
	}
	return endedOn, failure
}

func TestUnboughtCults3dModelNeverTakesAnotherOrder(t *testing.T) {
	_, failure := orderFlowOn(t, func(path string) string {
		switch path {
		case "/en/orders":
			return `<a href="/en/orders/111">Order</a>`
		case "/en/orders/111":
			return `<a href="/en/3d-model/art/other-model">Other</a><a href="/en/downloads/999">Download</a>`
		}
		return `<a href="/en/cart/add">Buy</a>`
	})
	if !errors.Is(failure, errCults3dNotOrdered) {
		t.Errorf("an order of another model must not be used, got %v", failure)
	}
}

func TestBoughtCults3dModelIsFoundAmongTheOrders(t *testing.T) {
	endedOn, failure := orderFlowOn(t, func(path string) string {
		switch path {
		case "/en/orders":
			return `<a href="/en/orders/222">Newer</a><a href="/en/orders/111">Older</a>`
		case "/en/orders/222":
			return `<a href="/en/3d-model/art/other-model">Other</a>`
		case "/en/orders/111":
			return `<a href="/en/3d-model/art/paid-dragon">Dragon</a><a href="/en/downloads/5">Download</a>`
		}
		return `<p>no order link here</p>`
	})
	if failure != nil || endedOn != "/en/orders/111" {
		t.Errorf("expected the model's own order, ended on %q with %v", endedOn, failure)
	}
}

// The cart post goes out without the browser, so it is answered separately.
// Everything else passes: the browser is driven over the same transport.
type cartStandIn struct {
	http.RoundTripper
	placeOrder func()
}

func (standIn cartStandIn) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Host != "cults3d.com" {
		return standIn.RoundTripper.RoundTrip(request)
	}
	standIn.placeOrder()
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: request}, nil
}

func TestFreelyPricedCults3dModelOpensTheOrderJustPlaced(t *testing.T) {
	orders := `<a href="/en/orders/111">Older</a>`
	previous := http.DefaultTransport
	http.DefaultTransport = cartStandIn{previous, func() { orders = `<a href="/en/orders/333">New</a>` + orders }}
	defer func() { http.DefaultTransport = previous }()

	endedOn, failure := orderFlowOn(t, func(path string) string {
		switch path {
		case "/en/3d-model/art/paid-dragon":
			return `<a href="/en/creations/paid-dragon/open_priced_lines/new">Get</a>`
		case "/en/orders":
			return orders
		}
		return `<p>page</p>`
	})
	if failure != nil || endedOn != "/en/orders/333" {
		t.Errorf("expected the new order, ended on %q with %v", endedOn, failure)
	}
}

func TestBlockedCults3dPageIsNotAPaidModel(t *testing.T) {
	_, failure := orderFlowOn(t, func(string) string { return `<script>window._cf_chl_opt = {}</script>` })
	if !errors.Is(failure, errCults3dChallenge) {
		t.Errorf("expected the bot check to be named, got %v", failure)
	}
	_, failure = orderFlowOn(t, func(string) string { return `<title>Just a moment - lamp</title>` })
	if !errors.Is(failure, errCults3dNotOrdered) {
		t.Errorf("a title alone is no bot check, got %v", failure)
	}
}

func TestUnboughtCults3dModelCountsAsLocked(t *testing.T) {
	if !SourceLocked(Cults3DRequiresPurchase + ":text") {
		t.Error("a paid model must not show as a failed update")
	}
}
