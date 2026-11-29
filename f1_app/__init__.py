from flask import Flask
from .routes import api
import logging

def create_app():
    app = Flask(
        __name__,
        static_folder='../static',
        static_url_path='/static',
        template_folder='../templates',
    )
    
    # Configure logging
    logging.basicConfig(level=logging.INFO)
    logger = logging.getLogger('f1_app')
    logger.info("Initializing F1 2026 AI Championship Predictor (Modular)")

    # Register Blueprints
    app.register_blueprint(api)

    from .security import install_global_limit
    install_global_limit(app)

    return app
